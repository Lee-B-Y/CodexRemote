import { open, realpath } from "node:fs/promises";
import { basename, isAbsolute, relative, sep } from "node:path";
import { isThreadId } from "./sidechats.js";

/** Inspect only the acknowledged child's own JSONL; context messages are hidden from typed history APIs. */
export async function verifySideChatRollout(home: string, path: string, child: string, developer: string, boundary: string): Promise<boolean> {
  if (!isThreadId(child) || !isAbsolute(path) || !basename(path).toLowerCase().endsWith(`-${child.toLowerCase()}.jsonl`) || !basename(path).startsWith("rollout-")) return false;
  try {
    const [root, file] = await Promise.all([realpath(home), realpath(path)]);
    const childPath = relative(root, file), parts = childPath.split(sep);
    if (isAbsolute(childPath) || parts.includes("..") || parts[0]?.toLowerCase() !== "sessions") return false;
    const handle = await open(file, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) return false;
      const prefix = Buffer.alloc(Math.min(stat.size, 256 * 1024));
      await handle.read(prefix, 0, prefix.length, 0);
      const first = parseLine(prefix.toString("utf8").split("\n")[0] ?? "");
      if (first?.type !== "session_meta" || object(first.payload)?.id !== child) return false;
      const size = Math.min(stat.size, 2 * 1024 * 1024), tail = Buffer.alloc(size);
      await handle.read(tail, 0, size, stat.size - size);
      let hasDeveloper = false, hasBoundary = false;
      for (const line of tail.toString("utf8").split("\n")) {
        const row = parseLine(line), item = object(row?.payload);
        if (row?.type !== "response_item" || item?.type !== "message" || !Array.isArray(item.content)) continue;
        const text = item.content.map(value => object(value)?.text ?? "").join("");
        if (item.role === "developer" && text === developer) hasDeveloper = true;
        if (item.role === "user" && text === boundary) hasBoundary = true;
      }
      return hasDeveloper && hasBoundary;
    } finally { await handle.close(); }
  } catch { return false; }
}

/** Paginated inherited history is referenced from ancestors. A child's own
 * bounded rollout must contain no actual user turn before we recover setup. */
export async function verifyUnusedSideChatRollout(home: string, path: string, child: string): Promise<boolean> {
  if (!isThreadId(child) || !isAbsolute(path) || !basename(path).toLowerCase().endsWith(`-${child.toLowerCase()}.jsonl`) || !basename(path).startsWith("rollout-")) return false;
  try {
    const [root, file] = await Promise.all([realpath(home), realpath(path)]);
    const childPath = relative(root, file), parts = childPath.split(sep);
    if (isAbsolute(childPath) || parts.includes("..") || parts[0]?.toLowerCase() !== "sessions") return false;
    const handle = await open(file, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return false;
      const content = Buffer.alloc(stat.size); await handle.read(content, 0, content.length, 0);
      if ((await handle.stat()).size !== stat.size) return false;
      const lines = content.toString("utf8").split("\n").filter(line => line.trim());
      const first = parseLine(lines[0] ?? "");
      if (first?.type !== "session_meta" || object(first.payload)?.id !== child) return false;
      for (const line of lines.slice(1)) {
        const row = parseLine(line), payload = object(row?.payload);
        if (!row || row.type === "compacted") return false;
        if (row.type === "response_item" && !(payload?.type === "message" && payload.role === "developer")) return false;
        if (row.type === "event_msg" && /^(task_started|task_complete|task_completed|turn_started|turn_completed|turn_aborted|user_message|agent_message|agent_reasoning|item_started|item_completed|error)$/.test(String(payload?.type))) return false;
      }
      return true;
    } finally { await handle.close(); }
  } catch { return false; }
}
function object(value: unknown): Record<string, any> | null { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : null; }
function parseLine(line: string): Record<string, any> | null { try { return object(JSON.parse(line)); } catch { return null; } }
