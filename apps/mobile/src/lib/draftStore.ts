export type DraftDeliveryMode = 'auto' | 'steer' | 'queue';
export type DraftSendOutcome = 'accepted' | 'not-sent' | 'unknown';
export interface DraftKey { scope: string; threadId: string }
export interface DraftSendContext {
  scope: string;
  threadId: string;
  requestId: string;
  clientUserMessageId: string;
  beforeDispatch: () => Promise<void>;
}
export type DraftSender = (content: string, files: File[] | undefined, mode: DraftDeliveryMode, attempt?: DraftSendContext)
  => Promise<boolean | DraftSendOutcome> | boolean | DraftSendOutcome;

export interface DraftAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  lastModified: number;
  blob: Blob;
}

export interface DraftValue {
  revision: string;
  content: string;
  selectedDeliveryMode: DraftDeliveryMode;
  attachments: DraftAttachment[];
}
type DraftPatch = Partial<Pick<DraftValue, 'content' | 'selectedDeliveryMode' | 'attachments'>>;

export interface DraftAttempt {
  requestId: string;
  clientUserMessageId: string;
  revision: string;
  state: 'prepared' | 'dispatching' | 'unknown';
  snapshot?: DraftValue;
}

/** Blobs live in the same atomic record as their references and send snapshot. */
export interface StoredDraft extends DraftKey {
  schema: 1;
  current: DraftValue | null;
  attempt: DraftAttempt | null;
  lastViewedAt: number;
}

export interface DraftPersistence {
  read(key: DraftKey): Promise<StoredDraft | null>;
  change(key: DraftKey, update: (value: StoredDraft | null) => StoredDraft | null): Promise<StoredDraft | null>;
  sweep(update: (value: StoredDraft) => StoredDraft | null): Promise<void>;
}

export interface DraftSnapshot {
  draft: DraftValue;
  attempt: DraftAttempt | null;
  ready: boolean;
  saving: boolean;
  error: string | null;
}

export const DRAFT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DATABASE_NAME = 'codex-mobile-drafts';
const STORE_NAME = 'drafts';

/** Profile and credential UUIDs isolate aliases without ever reading a token. */
export function draftScope(profile: { id: string; credentialId?: string; serverUrl: string }): string {
  const endpoint = new URL(profile.serverUrl.trim());
  // Connection secrets must not be smuggled into the namespace as URL userinfo/query.
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error('设备地址不能包含凭据、查询参数或片段');
  return JSON.stringify(['draft-v1', profile.id, profile.credentialId ?? 'legacy', endpoint.toString().replace(/\/+$/, '')]);
}

function id(key: DraftKey): string { return JSON.stringify([key.scope, key.threadId]); }
function emptyDraft(): DraftValue {
  return { revision: crypto.randomUUID(), content: '', selectedDeliveryMode: 'auto', attachments: [] };
}
function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function sameAttempt(attempt: DraftAttempt | null | undefined, context: Pick<DraftSendContext, 'requestId' | 'clientUserMessageId'>): boolean {
  return attempt?.requestId === context.requestId && attempt.clientUserMessageId === context.clientUserMessageId;
}
function expire(value: StoredDraft, now: number): StoredDraft | null {
  if (Number.isFinite(value.lastViewedAt) && now - value.lastViewedAt <= DRAFT_RETENTION_MS) return value;
  if (!value.attempt) return null;
  const { snapshot: _snapshot, ...attempt } = value.attempt;
  return { ...value, current: null, attempt: { ...attempt, state: 'unknown' } };
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('此环境无法持久保存草稿（IndexedDB 不可用）')); return; }
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('草稿数据库打开失败'));
    request.onblocked = () => reject(new Error('草稿数据库被其他窗口占用，请关闭旧窗口后重试'));
  });
}

export class IndexedDbDraftPersistence implements DraftPersistence {
  async read(key: DraftKey): Promise<StoredDraft | null> {
    const database = await openDatabase();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readonly');
        const request = transaction.objectStore(STORE_NAME).get(id(key));
        transaction.oncomplete = () => resolve(request.result ?? null);
        transaction.onerror = () => reject(transaction.error ?? request.error);
        transaction.onabort = () => reject(transaction.error ?? new Error('草稿读取已中止'));
      });
    } finally { database.close(); }
  }

  async change(key: DraftKey, update: (value: StoredDraft | null) => StoredDraft | null): Promise<StoredDraft | null> {
    const database = await openDatabase();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readwrite');
        const store = transaction.objectStore(STORE_NAME);
        const request = store.get(id(key));
        let result: StoredDraft | null = null;
        let failure: unknown;
        request.onsuccess = () => {
          try {
            result = update(request.result ?? null);
            if (result) store.put(result, id(key));
            else store.delete(id(key));
          } catch (error) { failure = error; transaction.abort(); }
        };
        transaction.oncomplete = () => resolve(result);
        transaction.onerror = () => reject(failure ?? transaction.error ?? request.error);
        transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('草稿保存已中止'));
      });
    } finally { database.close(); }
  }

  async sweep(update: (value: StoredDraft) => StoredDraft | null): Promise<void> {
    const database = await openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readwrite');
        const request = transaction.objectStore(STORE_NAME).openCursor();
        let failure: unknown;
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          try {
            const previous = cursor.value as StoredDraft;
            const next = update(previous);
            if (!next) cursor.delete();
            else if (next !== previous) cursor.update(next);
            cursor.continue();
          } catch (error) { failure = error; transaction.abort(); }
        };
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(failure ?? transaction.error);
        transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('草稿清理已中止'));
      });
    } finally { database.close(); }
  }
}

/** Ownership is independent of React. Unmount never cancels queued writes. */
export class DraftStore {
  private tail: Promise<unknown> = Promise.resolve();
  private sessions = new Map<string, DraftSession>();
  constructor(private persistence: DraftPersistence = new IndexedDbDraftPersistence(), readonly now: () => number = Date.now) {}

  session(key: DraftKey): DraftSession {
    if (!key.scope || !key.threadId || key.threadId === 'global') throw new Error('草稿必须绑定设备和真实会话');
    const existing = this.sessions.get(id(key));
    if (existing) return existing;
    const session = new DraftSession(this, { ...key });
    this.sessions.set(id(key), session);
    return session;
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation, operation);
    this.tail = next.catch(() => undefined);
    return next;
  }

  read(key: DraftKey): Promise<StoredDraft | null> { return this.run(() => this.persistence.read(key)); }
  change(key: DraftKey, update: (value: StoredDraft | null) => StoredDraft | null): Promise<StoredDraft | null> {
    return this.run(() => this.persistence.change(key, update));
  }

  async flush(): Promise<void> {
    await Promise.all([...this.sessions.values()].map(session => session.flush()));
    await this.tail;
  }

  async prune(now = this.now()): Promise<void> {
    await this.flush();
    await this.run(() => this.persistence.sweep(value => expire(value, now)));
    for (const session of this.sessions.values()) session.expire(now);
  }
}

export class DraftSession {
  private listeners = new Set<() => void>();
  private state: DraftSnapshot = { draft: emptyDraft(), attempt: null, ready: false, saving: false, error: null };
  private hydration: Promise<void> | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private editGeneration = 0;
  private pending = 0;
  private lastViewedAt = 0;
  private savedRevision: string | null = null;
  private earlyPatch: DraftPatch = {};

  constructor(private store: DraftStore, readonly key: DraftKey) { void this.ready().catch(() => undefined); }
  getSnapshot = (): DraftSnapshot => this.state;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(patch: Partial<DraftSnapshot>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  ready(): Promise<void> {
    if (this.state.ready) return Promise.resolve();
    if (this.hydration) return this.hydration;
    this.hydration = (async () => {
      const stored = await this.store.read(this.key);
      let loaded = stored ? expire(stored, this.store.now()) : null;
      if (loaded?.attempt && loaded.attempt.state !== 'unknown') {
        loaded = { ...loaded, attempt: { ...loaded.attempt, state: 'unknown' } };
      }
      if (stored) {
        loaded = await this.store.change(this.key, current => {
          const recovered = current ? expire(current, this.store.now()) : null;
          return recovered?.attempt ? { ...recovered, attempt: { ...recovered.attempt, state: 'unknown' } } : recovered;
        });
      }
      this.lastViewedAt = Math.max(this.lastViewedAt, loaded?.lastViewedAt ?? 0);
      const restored = loaded?.current ?? emptyDraft();
      const hasEarlyEdits = Object.keys(this.earlyPatch).length > 0;
      const draft = hasEarlyEdits ? { ...restored, ...this.earlyPatch, revision: this.state.draft.revision } : restored;
      this.earlyPatch = {};
      this.savedRevision = loaded?.current?.revision ?? (hasEarlyEdits ? null : draft.revision);
      this.publish({ draft, attempt: loaded?.attempt ?? null, ready: true, error: null });
    })().catch(error => {
      this.publish({ error: errorMessage(error) });
      throw error;
    }).finally(() => { this.hydration = null; });
    return this.hydration;
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    this.pending += 1;
    this.publish({ saving: true });
    const next = this.tail.catch(() => undefined).then(async () => { await this.ready(); return operation(); });
    this.tail = next;
    void next.then(() => {
      this.pending -= 1;
      this.publish({ saving: this.pending > 0 });
    }, error => {
      this.pending -= 1;
      this.publish({ saving: this.pending > 0, error: errorMessage(error) });
    });
    return next;
  }

  private apply(stored: StoredDraft | null, generation: number): void {
    this.lastViewedAt = Math.max(this.lastViewedAt, stored?.lastViewedAt ?? 0);
    const patch: Partial<DraftSnapshot> = { attempt: stored?.attempt ?? null };
    if (generation === this.editGeneration) {
      patch.draft = stored?.current ?? emptyDraft();
      this.savedRevision = patch.draft.revision;
    }
    this.publish(patch);
  }

  edit(patch: DraftPatch): void {
    const viewedAt = this.store.now();
    const hydratedAtEdit = this.state.ready;
    if (this.state.ready) this.expire(viewedAt);
    else this.earlyPatch = { ...this.earlyPatch, ...patch };
    const draft = { ...this.state.draft, ...patch, revision: crypto.randomUUID() };
    this.editGeneration += 1;
    const generation = this.editGeneration;
    this.lastViewedAt = viewedAt;
    this.publish({ draft });
    void this.enqueue(async () => {
      // Once hydrated, memory contains all unsaved edits, including a previous
      // failed field write. Before hydration, use the merged restored state.
      const completeDraft = hydratedAtEdit ? draft : { ...this.state.draft, revision: draft.revision };
      const stored = await this.store.change(this.key, previous => {
        const retained = previous ? expire(previous, viewedAt) : null;
        return { schema: 1, ...this.key,
          current: completeDraft,
          attempt: retained?.attempt ?? null, lastViewedAt: Math.max(viewedAt, retained?.lastViewedAt ?? 0) };
      });
      this.savedRevision = draft.revision;
      if (generation === this.editGeneration) this.publish({ draft: stored!.current!, error: null });
    }).catch(() => undefined);
  }

  setFiles(files: File[]): void {
    this.edit({ attachments: files.map(file => ({ id: crypto.randomUUID(), name: file.name,
      mimeType: file.type, size: file.size, lastModified: file.lastModified,
      blob: new Blob([file], { type: file.type }) })) });
  }

  files(draft = this.state.draft): File[] {
    return draft.attachments.map(file => new File([file.blob], file.name, { type: file.mimeType, lastModified: file.lastModified }));
  }

  async flush(): Promise<void> {
    await this.ready();
    await this.tail;
    if (this.state.error || this.savedRevision !== this.state.draft.revision) throw new Error(this.state.error ?? '草稿仍未保存');
  }

  async retrySave(): Promise<void> {
    await this.ready();
    const draft = this.state.draft, viewedAt = this.lastViewedAt || this.store.now();
    await this.enqueue(async () => {
      await this.store.change(this.key, previous => {
        const localAttempt = this.state.attempt;
        const attempt = localAttempt?.state === 'unknown' && sameAttempt(previous?.attempt, localAttempt)
          ? { ...previous!.attempt!, state: 'unknown' as const } : previous?.attempt ?? null;
        return { schema: 1, ...this.key, current: draft, attempt, lastViewedAt: Math.max(viewedAt, previous?.lastViewedAt ?? 0) };
      });
      this.savedRevision = draft.revision;
      this.publish({ error: null });
    });
  }

  async markViewed(now = this.store.now()): Promise<void> {
    const generation = this.editGeneration;
    await this.enqueue(async () => {
      // Expiration must inspect the previous viewing time inside the same
      // transaction as the touch. Foregrounding cannot revive expired Blobs.
      const stored = await this.store.change(this.key, previous => {
        const retained = previous ? expire(previous, now) : null;
        return retained ? { ...retained, lastViewedAt: Math.max(now, retained.lastViewedAt) } : null;
      });
      this.apply(stored, generation);
      this.lastViewedAt = Math.max(this.lastViewedAt, now);
    });
  }

  async prepareSend(): Promise<{ draft: DraftValue; files: File[]; context: DraftSendContext }> {
    await this.flush();
    const draft = this.state.draft, generation = this.editGeneration;
    if (!draft.content.trim() && !draft.attachments.length) throw new Error('草稿为空');
    const attempt: DraftAttempt = { requestId: `draft_${crypto.randomUUID()}`, clientUserMessageId: crypto.randomUUID(),
      revision: draft.revision, state: 'prepared', snapshot: draft };
    await this.enqueue(async () => {
      const stored = await this.store.change(this.key, previous => {
        if (previous?.attempt) throw new Error('上一条消息的结果尚未确认，请先核对会话历史');
        if (previous?.current?.revision !== draft.revision) throw new Error('草稿已变化，请重新发送');
        return { ...previous, attempt };
      });
      this.apply(stored, generation);
      this.publish({ error: null });
    });
    const context: DraftSendContext = { ...this.key, requestId: attempt.requestId, clientUserMessageId: attempt.clientUserMessageId,
      beforeDispatch: async () => {
        const dispatchGeneration = this.editGeneration;
        await this.enqueue(async () => {
          const stored = await this.store.change(this.key, previous => {
            if (!sameAttempt(previous?.attempt, context) || previous?.attempt?.state !== 'prepared') throw new Error('发送记录已经失效，未再次投递');
            return { ...previous!, attempt: { ...previous!.attempt!, state: 'dispatching' } };
          });
          this.apply(stored, dispatchGeneration);
        });
      } };
    return { draft, files: this.files(draft), context };
  }

  async settle(context: DraftSendContext, outcome: DraftSendOutcome): Promise<void> {
    const generation = this.editGeneration;
    try { await this.enqueue(async () => {
      const stored = await this.store.change(this.key, previous => {
        if (!sameAttempt(previous?.attempt, context)) return previous;
        const attempt = previous!.attempt!;
        if (outcome === 'unknown') return { ...previous!, attempt: { ...attempt, state: 'unknown' } };
        const current = outcome === 'accepted' && previous!.current?.revision === attempt.revision ? null : previous!.current;
        return current ? { ...previous!, current, attempt: null } : null;
      });
      this.apply(stored, generation);
      this.publish({ error: null });
    }); } catch (error) {
      if (sameAttempt(this.state.attempt, context)) this.publish({ attempt: { ...this.state.attempt!, state: 'unknown' } });
      throw error;
    }
  }

  async resolveUnknown(outcome: 'accepted' | 'not-sent'): Promise<void> {
    await this.ready();
    const attempt = this.state.attempt;
    if (!attempt || attempt.state !== 'unknown') throw new Error('没有等待核对的发送记录');
    await this.settle({ ...this.key, requestId: attempt.requestId, clientUserMessageId: attempt.clientUserMessageId, beforeDispatch: async () => undefined }, outcome);
  }

  expire(now: number): void {
    if (now - this.lastViewedAt <= DRAFT_RETENTION_MS) return;
    const attempt = this.state.attempt;
    const { snapshot: _snapshot, ...identity } = attempt ?? {};
    const draft = emptyDraft(); this.savedRevision = draft.revision;
    this.publish({ draft, attempt: attempt ? { ...identity, state: 'unknown' } as DraftAttempt : null });
  }
}

export const draftStore = new DraftStore();
export const flushDrafts = (): Promise<void> => draftStore.flush();
export const pruneStoredDrafts = (now?: number): Promise<void> => draftStore.prune(now);
export const touchDraftViewed = (key: DraftKey, now?: number): Promise<void> => draftStore.session(key).markViewed(now);

export async function submitDraft(session: DraftSession, mode: DraftDeliveryMode, sender: DraftSender): Promise<DraftSendOutcome> {
  const prepared = await session.prepareSend();
  let outcome: DraftSendOutcome;
  try {
    const result = await sender(prepared.draft.content, prepared.files, mode, prepared.context);
    outcome = result === true ? 'accepted' : result === false ? 'not-sent' : result;
  } catch {
    // The callback may have thrown after writing to the network. Never infer non-delivery.
    outcome = 'unknown';
  }
  await session.settle(prepared.context, outcome);
  return outcome;
}
