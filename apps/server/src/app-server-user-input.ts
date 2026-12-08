import type { UserInputRequest } from "@codex-mobile/protocol";
import { canonicalTurns } from "./desktop-ipc-bridge.js";
import { asyncUserInputs } from "./user-input.js";

type RecordValue = Record<string, unknown>;
type Snapshot = { owner: number; turn: RecordValue | null };

// This cache only follows threads actually loaded by this App Server. Reading
// shared history alone never grants authority to answer another writer's form.
export class AppServerUserInputs {
  private readonly threads = new Map<string, Snapshot>();
  private nextOwner = 0;

  identity(threadId: string): number | undefined { return this.threads.get(threadId)?.owner; }
  snapshot(threadId: string): Snapshot | undefined { return this.threads.get(threadId); }
  release(threadId: string): void { this.threads.delete(threadId); }
  clear(): string[] { const ids = [...this.threads.keys()]; this.threads.clear(); return ids; }

  acquire(threadId: string, thread: RecordValue): void {
    const turn = record(canonicalTurns(thread).at(-1));
    this.threads.set(threadId, { owner: this.threads.get(threadId)?.owner ?? ++this.nextOwner, turn });
  }

  restore(threadId: string, before: Snapshot, turns: RecordValue[]): void {
    // A live notification or owner change during the history read wins.
    if (this.threads.get(threadId) !== before) return;
    const stored = record(canonicalTurns({ turns }).at(-1));
    if (before.turn && (!stored || turnId(stored) !== turnId(before.turn))) return;
    if (!before.turn) {
      this.threads.set(threadId, { owner: before.owner, turn: stored });
      return;
    }
    const items = new Map<string, unknown>();
    for (const value of [...array(before.turn.items), ...array(stored?.items)]) {
      const item = record(value), id = item?.id ?? item?.itemId;
      if (typeof id === "string") items.set(id, { ...record(items.get(id)), ...item });
    }
    const status = /interrupt|fail|cancel/i.test(String(before.turn.status ?? "")) ? before.turn.status : stored?.status ?? before.turn.status;
    this.threads.set(threadId, { owner: before.owner, turn: { ...before.turn, ...stored, status, items: [...items.values()] } });
  }

  observe(method: string, params: RecordValue): void {
    const threadId = typeof params.threadId === "string" ? params.threadId : null;
    if (!threadId) return;
    const current = this.threads.get(threadId);
    const turn = record(params.turn);
    if (method === "turn/started" && turn && turnId(turn)) {
      this.threads.set(threadId, { owner: current?.owner ?? ++this.nextOwner, turn: { ...turn, items: Array.isArray(turn.items) ? turn.items : [] } });
      return;
    }
    if (!current) return;
    if (method === "thread/status/changed" && record(params.status)?.type === "notLoaded") {
      this.release(threadId);
      return;
    }
    if (method === "turn/completed" && turn && turnId(turn) === turnId(current.turn)) {
      this.threads.set(threadId, { owner: current.owner, turn: { ...current.turn, ...turn,
        items: Array.isArray(turn.items) && turn.items.length ? turn.items : current.turn?.items ?? [] } });
      return;
    }
    const item = record(params.item);
    if ((method !== "item/started" && method !== "item/completed") || !item || !current.turn || params.turnId !== turnId(current.turn)) return;
    const id = item.id ?? item.itemId;
    if (typeof id !== "string") return;
    const items = Array.isArray(current.turn.items) ? [...current.turn.items] : [];
    const index = items.findIndex(value => { const old = record(value); return (old?.id ?? old?.itemId) === id; });
    if (index < 0) items.push(item);
    else items[index] = { ...record(items[index]), ...item };
    this.threads.set(threadId, { owner: current.owner, turn: { ...current.turn, items } });
  }

  pending(threadId: string): UserInputRequest[] {
    const turn = this.threads.get(threadId)?.turn;
    if (!turn || /interrupt|fail|cancel/i.test(String(turn.status ?? ""))) return [];
    return asyncUserInputs(threadId, { turns: [turn] });
  }
}

function record(value: unknown): RecordValue | null { return value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : null; }
function turnId(turn: RecordValue | null): unknown { return turn?.id ?? turn?.turnId; }
function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
