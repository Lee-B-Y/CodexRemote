import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface SideChatIdentity { parentThreadId: string | null; persistent: boolean }
export const SIDECHAT_SOURCE_PREFIX = "codex-mobile-sidechat:";
const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isThreadId(value: unknown): value is string { return typeof value === "string" && THREAD_ID.test(value); }

/** Read only candidate parents. App Server still authorizes and supplies the threads. */
export function indexedSideChatParents(directory: string): string[] {
  let db: DatabaseSync | undefined;
  try {
    const file = readdirSync(directory)
      .filter(name => /^state_\d+\.sqlite$/.test(name))
      .sort((a, b) => Number(b.slice(6, -7)) - Number(a.slice(6, -7)))[0];
    if (!file) return [];
    db = new DatabaseSync(join(directory, file), { readOnly: true });
    return db.prepare(`
      SELECT DISTINCT child.attached_thread_parent_id AS id
      FROM threads AS child JOIN threads AS parent ON parent.id = child.attached_thread_parent_id
      WHERE parent.archived = 0 AND child.archived = 0
      LIMIT 1000
    `).all().map(row => row.id).filter(isThreadId);
  } catch {
    // Older or unavailable state databases still support discovery on parent open.
    return [];
  } finally {
    db?.close();
  }
}

export function desktopTemporaryThread(thread: Record<string, unknown>): boolean {
  return thread.ephemeral === true && thread.source === "vscode" && thread.threadSource === "user"
    && !thread.parentThreadId && isThreadId(thread.id);
}
export function projectSideChatTurns(turns: Record<string, unknown>[], boundary: { createId: string; inheritedTurnId?: string | null }): { turns: Record<string, unknown>[]; hitBoundary: boolean } {
  for (let turnIndex = turns.length - 1; turnIndex >= 0; turnIndex--) {
    const turn = turns[turnIndex]!;
    const items = Array.isArray(turn.items) ? turn.items : [];
    const boundaryIndex = items.findIndex(item => {
      const serialized = JSON.stringify(item);
      return serialized.includes("Side conversation boundary.") && serialized.includes(`CodexRemote creation identity: ${boundary.createId}`);
    });
    if (boundaryIndex !== -1) {
      const remaining = items.slice(boundaryIndex + 1);
      return { turns: [...(remaining.length ? [{ ...turn, items: remaining }] : []), ...turns.slice(turnIndex + 1)], hitBoundary: true };
    }
  }
  if (boundary.inheritedTurnId) {
    const cutoff = turns.findIndex(turn => (turn.id ?? turn.turnId) === boundary.inheritedTurnId);
    if (cutoff !== -1) return { turns: turns.slice(cutoff + 1), hitBoundary: true };
  }
  // Older creation records without a proven cutoff remain readable only once
  // an explicit boundary is found; never expose inherited tasks as new input.
  if (!("inheritedTurnId" in boundary)) return { turns: [], hitBoundary: true };
  return { turns, hitBoundary: false };
}

/** Attachment is a persisted ownership relation. Fork lineage and agent ancestry are deliberately independent. */
export function attachedSideChat(thread: Record<string, unknown>): SideChatIdentity | null {
  if (isThreadId(thread.attachedToThreadId) && thread.attachedToThreadId !== thread.id)
    return { parentThreadId: thread.attachedToThreadId, persistent: true };
  if (thread.sideConversation !== true) return null;
  let parentThreadId: string | null = null;
  const path = thread.sideConversationParentNavigationPath;
  if (typeof path === "string" && /^\/local\/[^/?#]+(?:\?[^#]*)?(?:#.*)?$/.test(path)) {
    const url = new URL(path, "https://local.invalid");
    const candidate = url.pathname.slice("/local/".length);
    const hosts = url.searchParams.getAll("hostId");
    if (isThreadId(candidate) && candidate !== thread.id && hosts.length <= 1 && hosts.every(host => host === "local")) parentThreadId = candidate;
  }
  return { parentThreadId, persistent: false };
}

export async function discoverAttachedSideChats(
  list: (params: Record<string, unknown>) => Promise<{ data?: Record<string, unknown>[]; nextCursor?: string | null }>,
  parentId: string,
): Promise<{ children: Record<string, unknown>[]; complete: boolean }> {
  const children = new Map<string, Record<string, unknown>>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  // Bound the work independently of server page sizes, including empty pages.
  for (let page = 0; page < 50; page++) {
    const result = await list({ attachedToThreadId: parentId, archived: false, cursor, limit: 100, useStateDbOnly: true });
    for (const thread of result.data ?? []) {
      if (typeof thread.id === "string" && attachedSideChat(thread)?.parentThreadId === parentId) children.set(thread.id, thread);
    }
    cursor = result.nextCursor ?? null;
    if (!cursor) return { children: [...children.values()], complete: true };
    if (cursors.has(cursor)) break;
    cursors.add(cursor);
  }
  return { children: [...children.values()], complete: false };
}

