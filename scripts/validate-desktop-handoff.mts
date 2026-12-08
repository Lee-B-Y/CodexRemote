import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import WebSocket from "ws";
import { AppServerBridge } from "../apps/server/src/app-server-bridge.ts";
import { DesktopIpcBridge, canonicalTurns, conversationIsActive } from "../apps/server/src/desktop-ipc-bridge.ts";
import { MobileGateway } from "../apps/server/src/gateway.ts";
import { asyncUserInputs } from "../apps/server/src/user-input.ts";
import type { ServerConfig } from "../apps/server/src/config.ts";

// Explicit, one-shot acceptance. Never opens, resumes or sends to a pre-existing
// work thread. Run only with `create`; read the saved JSON for later inspection.
const completePending = process.argv[2] === "complete-pending-question";
if (!["create", "retry-before-prompt", "complete-pending-question", "verify"].includes(process.argv[2] ?? "")) throw new Error("Use create once; inspect evidence/desktop-handoff-validation.json afterwards.");
const reportPath = resolve("evidence/desktop-handoff-validation.json");
function replyCount(items: any[]): number {
  const ids = new Set(items.filter(i => (i.type === "userMessage" || (i.type === "steeringUserMessage" && i.status === "accepted"))
    && (i.content ?? i.input)?.some((p: any) => p.type === "text" && p.text?.includes("send_user_message_question_reply")))
    .map(i => i.serverUserMessageId ?? i.id));
  return ids.size;
}
if (process.argv[2] === "verify") {
  const saved = JSON.parse(await fs.readFile(reportPath, "utf8"));
  if (!saved.answerAttemptedAt || !saved.threadId) throw new Error("No answered acceptance to verify.");
  const ipc = new DesktopIpcBridge(true);
  try {
    await ipc.start();
    for (let i = 0; i < 100 && !ipc.ready; i++) await new Promise(r => setTimeout(r, 100));
    const thread = await ipc.openConversation(saved.threadId, "local", 10_000, false);
    const items = canonicalTurns(thread ?? {}).flatMap(t => Array.isArray(t.items) ? t.items : []) as any[];
    saved.structuredReplies = replyCount(items);
    saved.exactAnswers = items.filter(i => i.type === "agentMessage" && i.text?.trim() === "CMR_HANDOFF_ANSWER_OK").length;
    saved.pendingQuestions = asyncUserInputs(saved.threadId, thread ?? {}).length;
    saved.ok = ipc.hasOwner(saved.threadId) && saved.structuredReplies === 1 && saved.exactAnswers === 1 && saved.pendingQuestions === 0 && saved.helperTurnMethods?.length === 0;
    saved.verifiedAt = new Date().toISOString(); if (saved.ok) delete saved.error;
    await fs.writeFile(reportPath, JSON.stringify(saved, null, 2)); console.log(JSON.stringify(saved));
    if (!saved.ok) process.exitCode = 1;
  } finally { await ipc.stop(); }
  process.exit(process.exitCode ?? 0);
}
let previous: any;
if (existsSync(reportPath)) {
  previous = JSON.parse(await fs.readFile(reportPath, "utf8"));
  if (completePending) {
    if (!previous.threadId || !previous.desktopOwned || !previous.firstPromptAttemptedAt || previous.answerAttemptedAt || previous.ok)
      throw new Error("No safely resumable unanswered acceptance question.");
  } else if (process.argv[2] !== "retry-before-prompt" || previous.desktopOwned !== false || previous.firstPromptAttemptedAt || previous.ok)
      throw new Error("Acceptance already attempted; do not create/send again. Inspect the saved evidence.");
  await fs.copyFile(reportPath, `${reportPath}.failed-${Date.now()}`);
}
const executable = process.env.CODEX_BIN;
if (!executable) throw new Error("Set CODEX_BIN to the verified Desktop resources CLI.");
const cwd = resolve("evidence/desktop-handoff-project");
await fs.mkdir(cwd, { recursive: true });
const token = randomUUID() + randomUUID();
const config = {
  host: "127.0.0.1", port: 0, token, tokenDigest: createHash("sha256").update(token).digest(),
  allowedOrigins: new Set(["https://localhost"]), codexBin: executable, codexHome: "C:\\Users\\Lee\\.codex",
  codexArgs: [], packagedNodeReplRuntime: null, serverId: "isolated-handoff-test", desktopIpc: true,
  fileRoots: [cwd], uploadDirectory: cwd, promptQueueFile: resolve("evidence/unused-handoff-queue.json"),
} satisfies ServerConfig;
const bridge = new AppServerBridge({ codexBin: executable, env: { ...process.env, CODEX_HOME: config.codexHome }, expectedCodexHome: config.codexHome });
const methods: string[] = [];
const request = bridge.request.bind(bridge);
bridge.request = async (method, params) => { methods.push(method); return request(method, params); };
const desktop = new DesktopIpcBridge(true);
const gateway = new MobileGateway(bridge, config, desktop);
const server = createServer();
server.on("upgrade", (req, socket, head) => gateway.handleUpgrade(req, socket, head));
let ws: WebSocket | undefined;
const messages: any[] = [];
const report: any = completePending ? { ...previous, continuedAt: new Date().toISOString() } : { startedAt: new Date().toISOString(), cwd };
const save = () => fs.writeFile(reportPath, JSON.stringify(report, null, 2));
const wait = async <T>(fn: () => T | undefined | false, ms = 60_000): Promise<T> => {
  const until = Date.now() + ms;
  while (Date.now() < until) { const value = fn(); if (value) return value; await new Promise(r => setTimeout(r, 150)); }
  throw new Error("Acceptance condition timed out.");
};
const send = async (message: any, ms = 30_000) => {
  ws!.send(JSON.stringify(message));
  const result = await wait(() => messages.find(m => m.requestId === message.requestId), ms);
  if (result.type === "error") throw new Error(`${result.code}: ${result.message}`);
  return result;
};
await save();
try {
  await bridge.start(); await desktop.start(); await wait(() => desktop.ready, 10_000);
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("No test listener.");
  ws = new WebSocket(`ws://127.0.0.1:${address.port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`], { origin: "https://localhost" });
  ws.on("message", raw => messages.push(JSON.parse(raw.toString())));
  await new Promise<void>((r, reject) => { ws!.once("open", r); ws!.once("error", reject); });
  let threadId: string;
  if (completePending) {
    threadId = report.threadId;
    await send({ type: "thread.open", requestId: "open-existing-test", threadId });
    if (!desktop.hasOwner(threadId)) throw new Error("Existing acceptance Desktop owner unavailable.");
  } else {
    const began = Date.now();
    const created = await send({ type: "thread.start", requestId: "create-isolated", cwd });
    threadId = created.thread.thread.id;
    report.threadId = threadId; report.handoffMs = Date.now() - began;
    report.desktopOwned = desktop.hasOwner(threadId); report.owner = desktop.controlIdentity(threadId); report.creationMethods = [...methods];
    await save(); console.log(JSON.stringify({ stage: "handoff", ...report }));
    if (!report.desktopOwned) throw new Error("Desktop did not take ownership; no prompt was sent.");
  }
  const marker = "CMR_HANDOFF_ANSWER_OK";
  if (!completePending) {
  report.firstPromptAttemptedAt = new Date().toISOString(); await save();
  await send({ type: "turn.start", requestId: "test-question", threadId, clientUserMessageId: randomUUID(), text:
    `This is an isolated CodexRemote protocol acceptance test. Do not inspect files, execute commands, access the network or edit anything. Use functions.request_user_input_async to ask exactly one question titled "CodexRemote handoff test: choose a marker", with options "${marker}" and "CMR_OTHER". The validator will choose the first option. After asking, wait for the answer, then reply exactly with that answer and no extra text. Do not answer your own question.` });
  }
  const pending = await wait(() => {
    const snapshot = messages.filter(m => m.type === "user-input.snapshot" && m.threadId === threadId).at(-1);
    return snapshot?.requests?.length ? snapshot.requests[0] : undefined;
  });
  report.question = { id: pending.id, options: pending.questions[0].options }; await save();
  const answers = Object.fromEntries(pending.questions.map((q: any) => [q.id, [marker]]));
  report.answerAttemptedAt = new Date().toISOString(); await save();
  await send({ type: "user-input.answer", requestId: "test-answer", threadId, inputId: pending.id, clientUserMessageId: randomUUID(), answers });
  await wait(() => {
    const thread = desktop.getConversation(threadId);
    const items = canonicalTurns(thread ?? {}).flatMap(t => Array.isArray(t.items) ? t.items : []) as any[];
    return items.some(item => item.type === "agentMessage" && item.text?.trim() === marker) && !conversationIsActive(thread);
  });
  const items = canonicalTurns(desktop.getConversation(threadId) ?? {}).flatMap(t => Array.isArray(t.items) ? t.items : []) as any[];
  report.structuredReplies = replyCount(items);
  report.helperTurnMethods = methods.filter(m => m.startsWith("turn/"));
  report.ok = report.structuredReplies === 1 && report.helperTurnMethods.length === 0;
  if (report.ok) delete report.error;
  if (!report.ok) throw new Error("Expected one structured answer and no helper turn writes.");
  console.log(JSON.stringify({ stage: "complete", ...report }));
} catch (error) {
  report.error = String(error); console.error(report.error); process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString(); await save();
  ws?.terminate(); gateway.close(); await desktop.stop(); await bridge.stop();
  await new Promise<void>(r => server.close(() => r()));
}
