import { App as CapacitorApp } from '@capacitor/app';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { draftStore, type DraftKey, type DraftSession, type DraftSnapshot } from '../lib/draftStore';

const emptySnapshot: DraftSnapshot | null = null;
const emptySubscribe = () => () => undefined;
const emptyRead = () => emptySnapshot;

export function watchDraftLifecycle(session: DraftSession): () => void {
  // Web visibility and native foreground state are independent. A browser may
  // start hidden and never emit a native appStateChange when it becomes visible.
  let disposed = false, appActive = true;
  let listener: { remove: () => Promise<void> } | null = null;
  const viewOrFlush = () => {
    if (disposed) return;
    if (appActive && document.visibilityState !== 'hidden') void session.markViewed().catch(() => undefined);
    else void session.flush().catch(() => undefined);
  };
  viewOrFlush();
  document.addEventListener('visibilitychange', viewOrFlush);
  const timer = window.setInterval(viewOrFlush, 60_000);
  void CapacitorApp.addListener('appStateChange', ({ isActive }) => { appActive = isActive; viewOrFlush(); })
    .then(handle => { if (disposed) void handle.remove(); else listener = handle; }).catch(() => undefined);
  return () => {
    disposed = true; window.clearInterval(timer);
    document.removeEventListener('visibilitychange', viewOrFlush);
    void listener?.remove();
    void session.flush().catch(() => undefined);
  };
}

/** A selected thread borrows a session; its durable work never belongs to the component. */
export function useDraft(key?: DraftKey) {
  const scope = key?.scope, threadId = key?.threadId;
  const session = useMemo(() => scope && threadId ? draftStore.session({ scope, threadId }) : null, [scope, threadId]);
  const snapshot = useSyncExternalStore(session?.subscribe ?? emptySubscribe, session?.getSnapshot ?? emptyRead, session?.getSnapshot ?? emptyRead);

  useEffect(() => {
    return session ? watchDraftLifecycle(session) : undefined;
  }, [session]);

  return session && snapshot ? { session, snapshot } : null;
}
