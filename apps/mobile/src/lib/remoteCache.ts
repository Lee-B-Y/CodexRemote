import type { RemoteMessage, RemoteThread } from '../types/protocol';
import { parseQuestionReply } from './userInput';
import { orderThreadMessages } from './messageOrder';

export interface CachedHistoryState {
  nextCursor: string | null;
  backwardsCursor: string | null;
  hasMore: boolean;
  loaded: boolean;
}

export interface RemoteCacheSnapshot {
  schema: 4;
  savedAt: number;
  serverId?: string;
  syncVersion?: string;
  syncCursor: number;
  threadIndexVersion: number;
  selectedThreadId: string | null;
  threads: RemoteThread[];
  messagesByThread: Record<string, RemoteMessage[]>;
  historyByThread: Record<string, CachedHistoryState>;
  lastViewedAtByThread?: Record<string, number>;
}

const DB_NAME = 'codex-mobile-remote-cache';
const STORE_NAME = 'snapshots';
const FALLBACK_PREFIX = 'codex-mobile.remote-cache.v4.';
const FALLBACK_ROOT_PREFIX = 'codex-mobile.remote-cache.';
export const SESSION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_MESSAGES_PER_THREAD = 500;

export function cacheScope(serverUrl: string, token: string): string {
  const input = `${serverUrl.trim().replace(/\/+$/, '').toLowerCase()}\n${token}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function messagesForThread(threadId: string, messages: RemoteMessage[]): RemoteMessage[] {
  return messages.filter((message) => message.threadId === threadId);
}

export function sanitizeMessagesByThread(messagesByThread: Record<string, RemoteMessage[]>): Record<string, RemoteMessage[]> {
  return Object.fromEntries(
    Object.entries(messagesByThread).map(([threadId, messages]) => [threadId, orderThreadMessages([...new Map(
      messagesForThread(threadId, messages).map(message => [message.id, message]),
    ).values()]).map(message => {
      if (message.role !== 'user' || message.questionReplies) return message;
      const reply = parseQuestionReply(message.content);
      return reply ? { ...message, content: reply.content, questionReplies: reply.replies } : message;
    })]),
  );
}

export function sanitizeRemoteCache(snapshot: RemoteCacheSnapshot): RemoteCacheSnapshot {
  return { ...snapshot, messagesByThread: sanitizeMessagesByThread(snapshot.messagesByThread) };
}

export function expireRemoteCache(snapshot:RemoteCacheSnapshot,now=Date.now()):RemoteCacheSnapshot{
  const sanitized=sanitizeRemoteCache(snapshot);
  // Old versions did not record views. Give their existing cache one bounded migration window.
  const views=snapshot.lastViewedAtByThread??Object.fromEntries(
    [...new Set([...Object.keys(snapshot.messagesByThread),...Object.keys(snapshot.historyByThread),...(snapshot.selectedThreadId?[snapshot.selectedThreadId]:[])])]
      .map(id=>[id,snapshot.savedAt]));
  const retained=Object.fromEntries(Object.entries(views).filter(([,at])=>Number.isFinite(at)&&at>0&&now-at<=SESSION_RETENTION_MS)
    .map(([id,at])=>[id,Math.min(at,now)]));
  const keep=<T,>(entries:Record<string,T>)=>Object.fromEntries(Object.entries(entries).filter(([id])=>Object.hasOwn(retained,id)));
  return {...sanitized,lastViewedAtByThread:retained,messagesByThread:keep(sanitized.messagesByThread),historyByThread:keep(sanitized.historyByThread),
    selectedThreadId:snapshot.selectedThreadId&&Object.hasOwn(retained,snapshot.selectedThreadId)?snapshot.selectedThreadId:null};
}

export function compactCache(snapshot: RemoteCacheSnapshot,now=Date.now()): RemoteCacheSnapshot {
  const sanitized = expireRemoteCache(snapshot,now);
  const messagesByThread: Record<string, RemoteMessage[]> = {};
  for (const [threadId, messages] of Object.entries(sanitized.messagesByThread)) {
    messagesByThread[threadId] = messages
      // Reasoning shown in TransientActivity is turn-scoped live state. Persisting a
      // streaming summary lets a long-running task revive hours-old activity after an
      // app restart before the fresh snapshot arrives.
      .filter((message) => !(message.status === 'streaming' && message.itemType?.toLowerCase().includes('reasoning')))
      .slice(-MAX_MESSAGES_PER_THREAD)
      .map(({ detail: _detail, ...message }) => message);
  }
  return { ...sanitized, messagesByThread };
}

export async function loadRemoteCache(scope: string): Promise<RemoteCacheSnapshot | null> {
  try {
    const database = await openDatabase();
    if (database) {
      const value = await new Promise<unknown>((resolve, reject) => {
        const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(scope);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      database.close();
      if(!validSnapshot(value))return null;
      const cleaned=compactCache(value);
      await saveRemoteCache(scope,cleaned);
      return cleaned;
    }
  } catch {
    // Fall back to localStorage below.
  }
  try {
    const raw = globalThis.localStorage?.getItem(`${FALLBACK_PREFIX}${scope}`);
    const value: unknown = raw ? JSON.parse(raw) : null;
    if(!validSnapshot(value))return null;
    const cleaned=compactCache(value);
    await saveRemoteCache(scope,cleaned);
    return cleaned;
  } catch {
    return null;
  }
}

/** Sweep old endpoint/token scopes too, without touching the active in-memory scope. */
export async function pruneStoredRemoteCaches(exceptScope?:string,now=Date.now()):Promise<void>{
  try{
    const database=await openDatabase();
    if(database){
      try{await new Promise<void>((resolve,reject)=>{
        const tx=database.transaction(STORE_NAME,'readwrite');
        const request=tx.objectStore(STORE_NAME).openCursor();
        request.onsuccess=()=>{
          const cursor=request.result;if(!cursor)return;
          if(cursor.key!==exceptScope&&validSnapshot(cursor.value))cursor.update(compactCache(cursor.value,now));
          cursor.continue();
        };
        tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
      });}finally{database.close();}
    }
  }catch{ /* A storage failure cannot prevent reconnecting to the host. */ }
  try{
    const storage=globalThis.localStorage;
    if(!storage)return;
    const keys=Array.from({length:storage.length},(_,index)=>storage.key(index)).filter((key):key is string=>!!key&&key.startsWith(FALLBACK_ROOT_PREFIX));
    for(const key of keys){
      if(exceptScope&&key===FALLBACK_PREFIX+exceptScope)continue;
      try{
        const value:unknown=JSON.parse(storage.getItem(key)??'null');
        if(validSnapshot(value))storage.setItem(key,JSON.stringify(compactCache(value,now)));
        else storage.removeItem(key);
      }catch{storage.removeItem(key);}
    }
  }catch{ /* Best effort; retry next foreground/startup. */ }
}

export async function clearRemoteCache(scope?: string): Promise<void> {
  const failures: string[] = [];
  try {
    const database = await openDatabase();
    if (database) {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readwrite');
        const store = transaction.objectStore(STORE_NAME);
        if (scope) store.delete(scope);
        else store.clear();
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
    }
  } catch (error) {
    failures.push(error instanceof Error ? error.message : 'IndexedDB cache cleanup failed');
  }
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      const keys: string[] = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key?.startsWith(FALLBACK_ROOT_PREFIX)) continue;
        if (!scope || key.endsWith(`.${scope}`)) keys.push(key);
      }
      keys.forEach((key) => storage.removeItem(key));
    }
  } catch (error) {
    failures.push(error instanceof Error ? error.message : 'localStorage cache cleanup failed');
  }
  if (failures.length > 0) {
    throw new Error(`无法完全清除本地缓存：${failures.join('；')}`);
  }
}

export async function saveRemoteCache(scope: string, snapshot: RemoteCacheSnapshot): Promise<void> {
  const compacted = compactCache(snapshot);
  try {
    const database = await openDatabase();
    if (database) {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readwrite');
        transaction.objectStore(STORE_NAME).put(compacted, scope);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
      return;
    }
  } catch {
    // Fall back to localStorage below.
  }
  try {
    globalThis.localStorage?.setItem(`${FALLBACK_PREFIX}${scope}`, JSON.stringify(compacted));
  } catch {
    // A cache failure must never block the live connection.
  }
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function validSnapshot(value: unknown): value is RemoteCacheSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const snapshot = value as Partial<RemoteCacheSnapshot>;
  return snapshot.schema === 4
    && typeof snapshot.savedAt === 'number'
    && typeof snapshot.syncCursor === 'number'
    && typeof snapshot.threadIndexVersion === 'number'
    && Array.isArray(snapshot.threads)
    && Boolean(snapshot.messagesByThread && typeof snapshot.messagesByThread === 'object')
    && Boolean(snapshot.historyByThread && typeof snapshot.historyByThread === 'object');
}
