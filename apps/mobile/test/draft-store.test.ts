import { describe, expect, it, vi } from 'vitest';
import { DraftStore, draftScope, submitDraft, DRAFT_RETENTION_MS, type DraftKey, type DraftPersistence, type StoredDraft } from '../src/lib/draftStore';
import { watchDraftLifecycle } from '../src/hooks/useDraft';

vi.mock('@capacitor/app', () => ({ App: { addListener: async () => ({ remove: async () => undefined }) } }));

class MemoryPersistence implements DraftPersistence {
  values = new Map<string, StoredDraft>();
  readGate: Promise<void> | null = null;
  writeGate: Promise<void> | null = null;
  failWrites = false;
  private id(key: DraftKey) { return JSON.stringify([key.scope, key.threadId]); }
  async read(key: DraftKey) {
    const value = structuredClone(this.values.get(this.id(key)) ?? null);
    await this.readGate;
    return value;
  }
  async change(key: DraftKey, update: (value: StoredDraft | null) => StoredDraft | null) {
    await this.writeGate;
    if (this.failWrites) throw new Error('quota exceeded');
    const next = update(structuredClone(this.values.get(this.id(key)) ?? null));
    if (next) this.values.set(this.id(key), structuredClone(next));
    else this.values.delete(this.id(key));
    return structuredClone(next);
  }
  async sweep(update: (value: StoredDraft) => StoredDraft | null) {
    for (const [key, value] of this.values) {
      const next = update(structuredClone(value));
      if (next) this.values.set(key, structuredClone(next));
      else this.values.delete(key);
    }
  }
}

const key = { scope: 'device-a', threadId: 'real-thread' };

describe('durable draft identity and revisions', () => {
  it('isolates named profiles and credential revisions without storing a pairing token', () => {
    const profile = { id: 'named-a', credentialId: 'credential-a', serverUrl: 'https://host/' };
    expect(draftScope(profile)).toBe(draftScope({ ...profile, serverUrl: 'https://host' }));
    expect(draftScope(profile)).not.toBe(draftScope({ ...profile, id: 'named-b' }));
    expect(draftScope(profile)).not.toBe(draftScope({ ...profile, credentialId: 'credential-b' }));
    expect(draftScope(profile)).not.toBe(draftScope({ ...profile, serverUrl: 'https://other' }));
    expect(draftScope({ ...profile, serverUrl: 'https://host/Case' })).not.toBe(draftScope({ ...profile, serverUrl: 'https://host/case' }));
  });

  it('restores text, selected delivery mode and actual attachment bytes after replacing the store', async () => {
    const disk = new MemoryPersistence();
    const first = new DraftStore(disk, () => 1000).session(key);
    first.edit({ content: 'unsent', selectedDeliveryMode: 'queue' });
    first.setFiles([new File([new Uint8Array([0, 255, 13, 10])], 'bytes.bin', { type: 'application/octet-stream', lastModified: 77 })]);
    await first.flush();
    const restored = new DraftStore(disk, () => 1001).session(key);
    await restored.ready();
    expect(restored.getSnapshot().draft.content).toBe('unsent');
    expect(restored.getSnapshot().draft.selectedDeliveryMode).toBe('queue');
    const file = restored.files()[0]!;
    expect([file.name, file.type, file.size, file.lastModified]).toEqual(['bytes.bin', 'application/octet-stream', 4, 77]);
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual([0, 255, 13, 10]);
    const other = new DraftStore(disk).session({ ...key, scope: 'device-b' });
    await other.ready();
    expect(other.getSnapshot().draft.content).toBe('');
  });

  it('does not overwrite typing with a late hydration result', async () => {
    const disk = new MemoryPersistence();
    const seed = new DraftStore(disk).session(key);
    seed.edit({ content: 'old persisted' }); await seed.flush();
    let release!: () => void;
    disk.readGate = new Promise<void>(resolve => { release = resolve; });
    const next = new DraftStore(disk).session(key);
    next.edit({ content: 'new typing' });
    release(); await next.flush();
    expect(next.getSnapshot().draft.content).toBe('new typing');
    disk.readGate = null;
    const restored = new DraftStore(disk).session(key); await restored.ready();
    expect(restored.getSnapshot().draft.content).toBe('new typing');
  });

  it('preserves untouched persisted text and Blob bytes when only delivery mode changes before hydration', async () => {
    const disk = new MemoryPersistence(), seed = new DraftStore(disk).session(key);
    seed.edit({ content: 'existing unsent text' });
    seed.setFiles([new File(['existing bytes'], 'keep.txt')]); await seed.flush();
    let release!: () => void;
    disk.readGate = new Promise<void>(resolve => { release = resolve; });
    const restoring = new DraftStore(disk).session(key);
    restoring.edit({ selectedDeliveryMode: 'queue' });
    release(); await restoring.flush();
    expect(restoring.getSnapshot().draft.content).toBe('existing unsent text');
    expect(restoring.getSnapshot().draft.selectedDeliveryMode).toBe('queue');
    expect(await restoring.files()[0]?.text()).toBe('existing bytes');
    disk.readGate = null;
    const restarted = new DraftStore(disk).session(key); await restarted.ready();
    expect(restarted.getSnapshot().draft.content).toBe('existing unsent text');
    expect(await restarted.files()[0]?.text()).toBe('existing bytes');
  });

  it('preserves unsaved text after a failed write when the next edit only changes delivery mode', async () => {
    const disk = new MemoryPersistence(), session = new DraftStore(disk).session(key);
    session.edit({ content: 'old saved' }); await session.flush();
    disk.failWrites = true;
    session.edit({ content: 'new unsaved important text' });
    await expect(session.flush()).rejects.toThrow('quota exceeded');
    disk.failWrites = false;
    session.edit({ selectedDeliveryMode: 'queue' }); await session.flush();
    expect(session.getSnapshot().draft.content).toBe('new unsaved important text');
    const reopened = new DraftStore(disk).session(key); await reopened.ready();
    expect(reopened.getSnapshot().draft.content).toBe('new unsaved important text');
    expect(reopened.getSnapshot().draft.selectedDeliveryMode).toBe('queue');
  });

  it('applies multiple early field patches without losing untouched stored delivery mode or files', async () => {
    const disk = new MemoryPersistence(), seed = new DraftStore(disk).session(key);
    seed.edit({ content: 'old', selectedDeliveryMode: 'queue' });
    seed.setFiles([new File(['keep bytes'], 'keep.txt')]); await seed.flush();
    let release!: () => void;
    disk.readGate = new Promise<void>(resolve => { release = resolve; });
    const restoring = new DraftStore(disk).session(key);
    restoring.edit({ content: 'first typing' }); restoring.edit({ content: 'latest typing' });
    release(); await restoring.flush();
    expect(restoring.getSnapshot().draft.content).toBe('latest typing');
    expect(restoring.getSnapshot().draft.selectedDeliveryMode).toBe('queue');
    expect(await restoring.files()[0]?.text()).toBe('keep bytes');
  });

  it('does not replace a newer committed revision while recovering an old hydration read', async () => {
    const disk = new MemoryPersistence();
    const writer = new DraftStore(disk).session(key);
    writer.edit({ content: 'old' }); await writer.flush();
    let release!: () => void;
    disk.readGate = new Promise<void>(resolve => { release = resolve; });
    const reader = new DraftStore(disk).session(key);
    await Promise.resolve();
    writer.edit({ content: 'newly committed' }); await writer.flush();
    release(); await reader.ready();
    expect(reader.getSnapshot().draft.content).toBe('newly committed');
    expect([...disk.values.values()][0]?.current?.content).toBe('newly committed');
  });

  it('clears only the accepted revision and preserves new input with a different UUID', async () => {
    const session = new DraftStore(new MemoryPersistence()).session(key);
    session.edit({ content: 'sent text' }); await session.flush();
    const submission = await session.prepareSend();
    await submission.context.beforeDispatch();
    session.edit({ content: 'new unsent text', selectedDeliveryMode: 'queue' });
    await session.settle(submission.context, 'accepted');
    expect(session.getSnapshot().draft.content).toBe('new unsent text');
    expect(session.getSnapshot().draft.revision).not.toBe(submission.draft.revision);
    expect(session.getSnapshot().draft.selectedDeliveryMode).toBe('queue');
    const final = await session.prepareSend(); await final.context.beforeDispatch();
    await session.settle(final.context, 'accepted');
    expect(session.getSnapshot().draft.content).toBe('');
    expect(session.getSnapshot().attempt).toBeNull();
  });
});

describe('draft submission safety', () => {
  it('keeps the original device and thread while the visible conversation changes during prepare', async () => {
    const disk = new MemoryPersistence(), session = new DraftStore(disk).session(key);
    session.edit({ content: 'only for thread A' }); await session.flush();
    let release!: () => void;
    disk.writeGate = new Promise<void>(resolve => { release = resolve; });
    let visible = { scope: 'device-a', threadId: 'thread-a' };
    let target = visible;
    const sending = submitDraft(session, 'auto', (_content, _files, _mode, context) => {
      target = { scope: context?.scope ?? visible.scope, threadId: context?.threadId ?? visible.threadId };
      return false;
    });
    visible = { scope: 'device-b', threadId: 'thread-b' };
    release(); await sending;
    expect(target).toEqual({ scope: 'device-a', threadId: 'real-thread' });
  });

  it('preserves edits made while the dispatch-intent transaction is awaiting storage', async () => {
    const disk = new MemoryPersistence(), session = new DraftStore(disk).session(key);
    session.edit({ content: 'submitted' });
    const prepared = await session.prepareSend();
    let release!: () => void;
    disk.writeGate = new Promise<void>(resolve => { release = resolve; });
    const dispatch = prepared.context.beforeDispatch();
    session.edit({ content: 'new while saving dispatch intent' });
    release(); await dispatch; await session.flush();
    expect(session.getSnapshot().draft.content).toBe('new while saving dispatch intent');
  });

  it('treats a thrown sender as unknown and never calls it again during recovery', async () => {
    const disk = new MemoryPersistence(), session = new DraftStore(disk).session(key);
    session.edit({ content: 'may have arrived' });
    let calls = 0;
    const sender = async () => { calls += 1; throw new Error('connection lost'); };
    expect(await submitDraft(session, 'auto', sender)).toBe('unknown');
    expect(session.getSnapshot().attempt?.state).toBe('unknown');
    await expect(submitDraft(session, 'auto', sender)).rejects.toThrow();
    const recovered = new DraftStore(disk).session(key); await recovered.ready();
    expect(recovered.getSnapshot().draft.content).toBe('may have arrived');
    expect(calls).toBe(1);
  });

  it('keeps boolean sender compatibility and passes stable ids to the transport', async () => {
    const session = new DraftStore(new MemoryPersistence()).session(key);
    session.edit({ content: 'keep after local failure' });
    expect(await submitDraft(session, 'auto', () => false)).toBe('not-sent');
    expect(session.getSnapshot().draft.content).toBe('keep after local failure');
    expect(await submitDraft(session, 'auto', async (content, _files, _mode, context) => {
      expect(content).toBe('keep after local failure');
      expect(context?.requestId).toMatch(/^draft_/);
      expect(context?.clientUserMessageId).toBeTruthy();
      await context?.beforeDispatch(); return true;
    })).toBe('accepted');
    expect(session.getSnapshot().draft.content).toBe('');
  });

  it('durably records dispatching before the transport is allowed to send', async () => {
    const disk = new MemoryPersistence();
    const session = new DraftStore(disk).session(key);
    session.edit({ content: 'task' });
    const prepared = await session.prepareSend();
    expect([...disk.values.values()][0]?.attempt?.state).toBe('prepared');
    await prepared.context.beforeDispatch();
    const saved = [...disk.values.values()][0]?.attempt;
    expect(saved?.state).toBe('dispatching');
    expect(saved?.clientUserMessageId).toBe(prepared.context.clientUserMessageId);
    await expect(session.prepareSend()).rejects.toThrow();
  });

  it('keeps unknown results locked across process restart until explicit history review', async () => {
    const disk = new MemoryPersistence();
    const first = new DraftStore(disk).session(key);
    first.edit({ content: 'task' });
    const prepared = await first.prepareSend(); await prepared.context.beforeDispatch();
    const restored = new DraftStore(disk).session(key); await restored.ready();
    expect(restored.getSnapshot().attempt?.state).toBe('unknown');
    expect(restored.getSnapshot().attempt?.clientUserMessageId).toBe(prepared.context.clientUserMessageId);
    await expect(restored.prepareSend()).rejects.toThrow();
    await restored.resolveUnknown('not-sent');
    expect(restored.getSnapshot().draft.content).toBe('task');
    const reviewed = await restored.prepareSend();
    expect(reviewed.context.clientUserMessageId).not.toBe(prepared.context.clientUserMessageId);
  });

  it('preserves text on proven non-delivery and ignores a receipt for a different attempt', async () => {
    const session = new DraftStore(new MemoryPersistence()).session(key);
    session.edit({ content: 'keep' });
    const first = await session.prepareSend();
    await session.settle({ ...first.context, requestId: 'foreign' }, 'accepted');
    expect(session.getSnapshot().attempt).not.toBeNull();
    await session.settle(first.context, 'not-sent');
    expect(session.getSnapshot().draft.content).toBe('keep');
    expect(session.getSnapshot().attempt).toBeNull();
  });

  it('stops dispatch on persistence failure and exposes the failure while retaining local input', async () => {
    const disk = new MemoryPersistence();
    const session = new DraftStore(disk).session(key); await session.ready();
    disk.failWrites = true;
    session.edit({ content: 'not durable yet' });
    await expect(session.flush()).rejects.toThrow('quota exceeded');
    expect(session.getSnapshot().error).toContain('quota exceeded');
    await expect(session.prepareSend()).rejects.toThrow();
    expect(session.getSnapshot().draft.content).toBe('not durable yet');
    disk.failWrites = false;
    await session.retrySave();
    const prepared = await session.prepareSend();
    disk.failWrites = true;
    await expect(prepared.context.beforeDispatch()).rejects.toThrow('quota exceeded');
    expect([...disk.values.values()][0]?.attempt?.state).toBe('prepared');
  });

  it('leaves a recoverable unknown lock when saving the final send outcome fails', async () => {
    const disk = new MemoryPersistence(), session = new DraftStore(disk).session(key);
    session.edit({ content: 'accepted but cleanup failed' });
    const prepared = await session.prepareSend(); await prepared.context.beforeDispatch();
    disk.failWrites = true;
    await expect(session.settle(prepared.context, 'accepted')).rejects.toThrow('quota exceeded');
    expect(session.getSnapshot().attempt?.state).toBe('unknown');
    disk.failWrites = false;
    await session.retrySave();
    expect([...disk.values.values()][0]?.attempt?.state).toBe('unknown');
    await session.resolveUnknown('accepted');
    expect(session.getSnapshot().draft.content).toBe('');
  });
});

describe('draft viewing retention', () => {
  it('expires warm background text and Blobs before a foreground touch racing the global sweep', async () => {
    const disk = new MemoryPersistence(); let now = 1000;
    const store = new DraftStore(disk, () => now), session = store.session(key);
    session.edit({ content: 'expired text' }); session.setFiles([new File(['old bytes'], 'old.txt')]);
    await session.flush(); now += DRAFT_RETENTION_MS + 1;
    const pruning = store.prune();
    await session.markViewed(); await pruning;
    expect(session.getSnapshot().draft.content).toBe('');
    expect(session.files()).toEqual([]);
    expect([...disk.values.values()].some(value => value.current?.content === 'expired text')).toBe(false);
    expect([...disk.values.values()].some(value => value.current?.attachments.length)).toBe(false);
  });

  it('keeps only the unknown identity when touching an expired warm send attempt', async () => {
    const disk = new MemoryPersistence(); let now = 1000;
    const store = new DraftStore(disk, () => now), session = store.session(key);
    session.edit({ content: 'expired unknown text' }); session.setFiles([new File(['old'], 'old.txt')]);
    const prepared = await session.prepareSend(); await prepared.context.beforeDispatch();
    await session.settle(prepared.context, 'unknown');
    now += DRAFT_RETENTION_MS + 1;
    await session.markViewed();
    const tombstone = [...disk.values.values()][0]!;
    expect(tombstone.current).toBeNull();
    expect(tombstone.attempt?.snapshot).toBeUndefined();
    expect(session.getSnapshot().draft.content).toBe('');
    expect(session.files()).toEqual([]);
    expect(session.getSnapshot().attempt?.clientUserMessageId).toBe(prepared.context.clientUserMessageId);
  });

  it('counts an initially hidden web conversation when it later becomes actually visible', async () => {
    const disk = new MemoryPersistence(); let now = 1000;
    const session = new DraftStore(disk, () => now).session(key);
    session.edit({ content: 'draft' }); await session.flush();
    const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
    vi.stubGlobal('document', page);
    vi.stubGlobal('window', { setInterval, clearInterval });
    let stop: (() => void) | undefined;
    try {
      stop = watchDraftLifecycle(session);
      now = 2000; page.visibilityState = 'visible'; page.dispatchEvent(new Event('visibilitychange'));
      await session.flush();
      expect([...disk.values.values()][0]?.lastViewedAt).toBe(2000);
    } finally { stop?.(); vi.unstubAllGlobals(); }
  });

  it('keeps exactly seven days, counts edits as viewing and sweeps old device scopes', async () => {
    const disk = new MemoryPersistence(); let now = 1000;
    const store = new DraftStore(disk, () => now);
    const first = store.session(key); first.edit({ content: 'old' }); await first.flush();
    const second = store.session({ scope: 'device-b', threadId: 'same' });
    second.edit({ content: 'recent' }); await second.flush();
    now += DRAFT_RETENTION_MS;
    await store.prune(now);
    expect(disk.values.size).toBe(2);
    second.edit({ content: 'editing is viewing' }); await second.flush();
    now += 1; await store.prune(now);
    expect(disk.values.size).toBe(1);
    expect(first.getSnapshot().draft.content).toBe('');
    expect(second.getSnapshot().draft.content).toBe('editing is viewing');
  });

  it('does not renew retention on a send outcome and drops expired unknown attachment payloads', async () => {
    const disk = new MemoryPersistence(); let now = 1000;
    const store = new DraftStore(disk, () => now), session = store.session(key);
    session.edit({ content: 'payload' }); session.setFiles([new File(['secret bytes'], 'secret.txt')]);
    const prepared = await session.prepareSend(); await prepared.context.beforeDispatch();
    now += DRAFT_RETENTION_MS + 1;
    await session.settle(prepared.context, 'unknown'); await store.prune(now);
    const tombstone = [...disk.values.values()][0]!;
    expect(tombstone.current).toBeNull();
    expect(tombstone.attempt?.snapshot).toBeUndefined();
    expect(JSON.stringify(tombstone)).not.toContain('payload');
    expect(JSON.stringify(tombstone)).not.toContain('secret.txt');
    expect(session.getSnapshot().attempt?.state).toBe('unknown');
    await expect(session.prepareSend()).rejects.toThrow();
  });
});
