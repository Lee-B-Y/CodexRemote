import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { verifySideChatRollout, verifyUnusedSideChatRollout } from "../src/sidechat-evidence.js";

const child = "01a1f810-399b-7641-a0f3-faf8f80330d7";
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
it("proves a paginated child's own rollout has no user turn before recovering unconfigured setup", async () => {
  const home = await mkdtemp(join(tmpdir(), "sidechat-unused-")); dirs.push(home); await mkdir(join(home, "sessions"));
  const path = join(home, "sessions", `rollout-test-${child}.jsonl`), meta = { type: "session_meta", payload: { id: child } };
  const save = (rows: unknown[]) => writeFile(path, rows.map(value => JSON.stringify(value)).join("\n") + "\n");
  await save([meta]); expect(await verifyUnusedSideChatRollout(home, path, child)).toBe(true);
  await save([meta, { type: "event_msg", payload: { type: "task_started", turn_id: "own" } }, { type: "event_msg", payload: { type: "task_complete", turn_id: "own" } }]);
  expect(await verifyUnusedSideChatRollout(home, path, child)).toBe(false);
  await save([meta, { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "A finished own question" }] } }]);
  expect(await verifyUnusedSideChatRollout(home, path, child)).toBe(false);
});
it("checks exact roles, complete texts and child identity only in an acknowledged sessions rollout", async () => {
  const home = await mkdtemp(join(tmpdir(), "sidechat-evidence-")); dirs.push(home);
  await mkdir(join(home, "sessions"));
  const path = join(home, "sessions", `rollout-test-${child}.jsonl`);
  const lines = [
    { type: "session_meta", payload: { id: child } },
    { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "exact developer" }] } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "unique boundary" }] } },
  ];
  await writeFile(path, lines.map(value => JSON.stringify(value)).join("\n") + "\n");
  expect(await verifySideChatRollout(home, path, child, "exact developer", "unique boundary")).toBe(true);
  expect(await verifySideChatRollout(home, path, child, "developer", "unique boundary")).toBe(false);
  expect(await verifySideChatRollout(home, path, "01a1f810-35c2-7f52-a25c-2185875bec4b", "exact developer", "unique boundary")).toBe(false);
  const other = join(home, `rollout-test-${child}.jsonl`); await writeFile(other, lines.map(value => JSON.stringify(value)).join("\n"));
  expect(await verifySideChatRollout(home, other, child, "exact developer", "unique boundary")).toBe(false);
});
