import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { MobileGateway } from "../src/gateway.js";
import { SIDECHAT_DEVELOPER_INSTRUCTIONS, sideChatBoundary } from "../src/sidechat-creation.js";

const parentId = "01a1f810-35c2-7f52-a25c-2185875bec4b", childId = "01a1f810-399b-7641-a0f3-faf8f80330d7";
const parent = { id: parentId, name: "Parent", cwd: "C:\\project", historyMode: "paginated", source: "appServer" };
const child = { id: childId, attachedToThreadId: parentId, ephemeral: false, historyMode: "paginated", threadSource: "user", cwd: "C:\\project" };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function fixture(desktop?: any) {
  const dir = await mkdtemp(join(tmpdir(), "gateway-sidechat-"));
  const calls: { method: string; params: any }[] = [];
  const bridge = Object.assign(new EventEmitter(), { ready: true, request: async (method: string, params: any) => {
    calls.push({ method, params });
    if (method === "thread/list") return { data: params.attachedToThreadId ? [child] : [parent], nextCursor: null };
    if (method === "thread/read" || method === "thread/resume") return { thread: params.threadId === childId ? child : parent };
    if (method === "thread/turns/list") return { data: [], nextCursor: null };
    return {};
  } });
  const config = { host: "127.0.0.1", port: 0, token: "t".repeat(32), tokenDigest: createHash("sha256").update("t".repeat(32)).digest(), allowedOrigins: new Set(), codexBin: "unused", codexArgs: [], codexHome: dir, serverId: "test", desktopIpc: true, fileRoots: [], uploadDirectory: dir, promptQueueFile: join(dir, "queue.json") } as any;
  const gateway = new MobileGateway(bridge as any, config, desktop);
  cleanups.push(async () => { gateway.close(); await rm(dir, { recursive: true, force: true }); });
  const messages: any[] = [], socket = { readyState: 1, bufferedAmount: 0, send: (message: string) => messages.push(JSON.parse(message)) };
  (gateway as any).socketThreads.set(socket, new Set());
  const send = (message: any) => (gateway as any).handleClientMessage(socket, JSON.stringify(message));
  return { gateway, bridge, calls, messages, send, dir };
}

describe("gateway side chat integration", () => {
  it("discovers indexed side chats in a fresh directory snapshot without opening the parent", async () => {
    const f = await fixture();
    const db = new DatabaseSync(join(f.dir, "state_5.sqlite"));
    db.exec("CREATE TABLE threads(id TEXT, archived INTEGER, attached_thread_parent_id TEXT)");
    const insert = db.prepare("INSERT INTO threads VALUES (?, ?, ?)");
    insert.run(parentId, 0, null);
    insert.run(childId, 0, parentId);
    db.close();
    await f.send({ type: "threads.sync", requestId: "initial-snapshot" });
    expect(f.messages.find(m => m.requestId === "initial-snapshot").threads).toContainEqual(expect.objectContaining({
      id: childId, sideChat: { parentThreadId: parentId, persistent: true },
    }));
    expect(f.calls.some(call => call.method === "thread/resume")).toBe(false);
  });

  it("selects a live desktop side fork even when its history endpoint and parent metadata are unavailable on read", async () => {
    const f = await fixture();
    (f.bridge as any).sharedOwnerMode = true;
    (f.gateway as any).config.sharedDirectControl = true;
    const ephemeral = { id: childId, ephemeral: true, threadSource: "user", source: "vscode", cwd: parent.cwd };
    const request = f.bridge.request.bind(f.bridge);
    f.bridge.request = async (method, params) => {
      if (method === "thread/loaded/list") return { data: [childId] };
      if (method === "thread/read" && params.threadId === childId) return { thread: ephemeral };
      if (method === "thread/turns/list" && params.threadId === childId) throw Error("ephemeral threads do not support thread/turns/list");
      return request(method, params);
    };
    f.bridge.emit("notification", { method: "thread/started", params: { thread: { ...ephemeral, forkedFromId: parentId } } });
    await f.send({ type: "threads.sync", requestId: "ephemeral-snapshot" });
    expect(f.messages.find(m => m.requestId === "ephemeral-snapshot").threads).toContainEqual(expect.objectContaining({
      id: childId, sideChat: { parentThreadId: parentId, persistent: false },
    }));
    await f.send({ type: "thread.open", requestId: "open-ephemeral", threadId: childId });
    expect(f.messages.find(m => m.requestId === "open-ephemeral")).toMatchObject({
      type: "thread", thread: { thread: { id: childId, sideConversation: true, sideConversationParentNavigationPath: `/local/${parentId}` } },
    });
  });

  it("loads saved history during a Desktop IPC outage without resuming or allowing control", async () => {
    const desktop = Object.assign(new EventEmitter(), {
      ready: false, supported: true, canAdopt: true, hasOwner: () => false,
      isControlStateUncertain: () => false,
    });
    const f = await fixture(desktop);
    const request = f.bridge.request.bind(f.bridge);
    f.bridge.request = async (method, params) => method === "thread/turns/list"
      ? { data: [{ id: "saved-turn", items: [] }], nextCursor: "older" }
      : request(method, params);
    await f.send({ type: "thread.open", threadId: parentId, requestId: "offline-open" });
    expect(f.messages.find(m => m.requestId === "offline-open")).toMatchObject({
      type: "thread", thread: { thread: { id: parentId, turns: [{ id: "saved-turn" }] } },
      history: { nextCursor: "older", hasMore: true },
    });
    await expect((f.gateway as any).submitPreparedTurn(parentId, { input: [] }, "auto"))
      .rejects.toMatchObject({ code: "submission_state_unknown" });
    expect(f.calls.some(call => call.method === "thread/resume" || call.method.startsWith("turn/"))).toBe(false);
  });

  it("resumes a saved main thread on the shared writer only when sending and coalesces retries", async () => {
    const desktop = Object.assign(new EventEmitter(), {
      ready: false, supported: true, canAdopt: true, hasOwner: () => false,
      isControlStateUncertain: () => false,
    });
    const f = await fixture(desktop);
    (f.bridge as any).sharedOwnerMode = true;
    (f.gateway as any).config.sharedDirectControl = true;
    let loaded = false;
    let status = "notLoaded";
    let resumes = 0;
    const request = f.bridge.request.bind(f.bridge);
    f.bridge.request = async (method, params) => {
      if (method === "thread/loaded/list") return { data: loaded ? [parentId] : [] };
      if (method === "thread/read") return { thread: { ...parent, status: { type: status } } };
      if (method === "thread/resume") {
        expect(params).toEqual({ threadId: parentId, excludeTurns: true });
        resumes++;
        loaded = true;
        status = "idle";
        return { thread: { ...parent, status: { type: status } } };
      }
      return request(method, params);
    };
    const submission = { type: "turn.start", threadId: parentId, clientUserMessageId: "one-prompt", text: "test" };
    await f.send({ type: "thread.open", threadId: parentId, requestId: "history" });
    expect(f.messages.find(m => m.requestId === "history")).toMatchObject({ type: "thread" });
    expect(resumes).toBe(0);
    await f.send({ ...submission, requestId: "shared" });
    expect(f.messages.find(m => m.requestId === "shared")).toMatchObject({ type: "turn.started" });
    status = "active";
    await f.send({ ...submission, requestId: "reconnect" });
    expect(f.messages.find(m => m.requestId === "reconnect")).toMatchObject({ type: "turn.started" });
    await f.send({ ...submission, clientUserMessageId: "another-prompt", requestId: "busy" });
    expect(f.messages.find(m => m.requestId === "busy")).toMatchObject({ type: "error", code: "shared_thread_busy_before_send" });
    loaded = false;
    await f.send({ ...submission, clientUserMessageId: "steer", deliveryMode: "steer", requestId: "unloaded-steer" });
    expect(f.messages.find(m => m.requestId === "unloaded-steer")).toMatchObject({ type: "error", code: "shared_thread_not_loaded" });
    expect(f.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
    expect(resumes).toBe(1);
  });

  it("does not deliver after a failed shared resume and permits retrying the original message", async () => {
    const f = await fixture();
    (f.bridge as any).sharedOwnerMode = true;
    (f.gateway as any).config.sharedDirectControl = true;
    const request = f.bridge.request.bind(f.bridge);
    let loaded = false;
    let valid = false;
    f.bridge.request = async (method, params) => {
      if (method === "thread/loaded/list") return { data: loaded ? [parentId] : [] };
      if (method === "thread/read") return { thread: { ...parent, status: { type: loaded ? "idle" : "notLoaded" } } };
      if (method === "thread/resume") {
        if (!valid) return { thread: child };
        loaded = true;
        return { thread: parent };
      }
      return request(method, params);
    };
    const submission = { type: "turn.start", threadId: parentId, clientUserMessageId: "keep-draft", text: "draft" };
    await f.send({ ...submission, requestId: "unverified" });
    expect(f.messages.find(m => m.requestId === "unverified")).toMatchObject({ type: "error", code: "shared_thread_resume_failed" });
    expect(f.calls.some(call => call.method === "turn/start")).toBe(false);
    valid = true;
    await f.send({ ...submission, requestId: "retry" });
    expect(f.messages.find(m => m.requestId === "retry")).toMatchObject({ type: "turn.started" });
    expect(f.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
  });

  it("advertises creation only for the optional shared-owner transport", async () => {
    const f = await fixture(Object.assign(new EventEmitter(), { canAdopt: true }));
    (f.bridge as any).sharedOwnerMode = true;
    await f.send({ type: "threads.list", requestId: "shared-list" });
    expect(f.messages.find(m => m.requestId === "shared-list").threads[0]).toMatchObject({ historyMode: "paginated", canCreateSideChat: true });
  });
  it("keeps source history capability in summaries and lazily discovers hidden attached children when opening the main thread", async () => {
    const f = await fixture();
    await f.send({ type: "threads.list", requestId: "list" });
    expect(f.messages.find(m => m.type === "threads").threads[0]).toMatchObject({ historyMode: "paginated", canCreateSideChat: false });
    await f.send({ type: "thread.open", threadId: parentId, requestId: "open" });
    const discoveries = f.calls.filter(call => call.method === "thread/list" && call.params.attachedToThreadId);
    expect(discoveries).toHaveLength(1);
    const summaries = (f.gateway as any).threadIndex.snapshot();
    expect(summaries.find((thread: any) => thread.id === childId)).toMatchObject({ sideChat: { parentThreadId: parentId, persistent: true } });
    await f.send({ type: "thread.open", threadId: parentId, requestId: "open-again" });
    expect(f.calls.filter(call => call.method === "thread/list" && call.params.attachedToThreadId)).toHaveLength(1);
  });

  it("rejects creation without a ready Windows Desktop handoff instead of falling back to the shared writer", async () => {
    const f = await fixture();
    await f.send({ type: "thread.sidechat.start", parentThreadId: parentId, clientRequestId: "create-once", requestId: "create" });
    expect(f.messages.find(m => m.requestId === "create")).toMatchObject({ type: "error", code: "sidechat_unsupported" });
    expect(f.calls.some(call => call.method === "thread/fork" || call.method === "turn/start")).toBe(false);
  });

  it("returns the completed creation again while Desktop is offline without resetting the user's later settings", async () => {
    const desktop = Object.assign(new EventEmitter(), { ready: false, canAdopt: true, hasOwner: () => false });
    const f = await fixture(desktop);
    const ledger = await (f.gateway as any).loadSideChatCreations();
    const entry = await ledger.begin(parentId, "completed-request");
    await ledger.update(entry.key, { childId, phase: "ready", exitConfirmed: true, inheritedTurnId: "ancestor", safety: { sandbox: { type: "read-only" }, approvalPolicy: "on-request", approvalsReviewer: "auto_review" } });
    const original = f.bridge.request.bind(f.bridge);
    f.bridge.request = async (method, params) => method === "thread/read" && params.threadId === childId
      ? { thread: { ...child, turns: [{ id: "ancestor", items: [] }, { id: "own", items: [{ type: "userMessage", content: [{ type: "text", text: "side question" }] }] }] } }
      : original(method, params);
    await f.send({ type: "thread.sidechat.start", parentThreadId: parentId, clientRequestId: "completed-request", requestId: "repeat" });
    expect(f.messages.find(m => m.requestId === "repeat")).toMatchObject({ type: "thread", thread: { thread: { id: childId } } });
    expect(f.messages.find(m => m.requestId === "repeat").thread.thread.turns.map((turn: any) => turn.id)).toEqual(["own"]);
    expect(f.calls.some(call => ["thread/fork", "turn/start"].includes(call.method))).toBe(false);
  });

  it("allows history inspection without handing an unfinished side chat to Desktop or a second writer", async () => {
    let adoptions = 0;
    const desktop = Object.assign(new EventEmitter(), { ready: true, supported: true, canAdopt: true, hasOwner: () => false,
      openConversation: async () => null, adoptConversation: async () => { adoptions++; return null; }, isControlStateUncertain: () => false });
    const f = await fixture(desktop);
    const ledger = await (f.gateway as any).loadSideChatCreations();
    const entry = await ledger.begin(parentId, "unfinished-request");
    await ledger.update(entry.key, { childId, phase: "forked", exitConfirmed: true });
    (f.gateway as any).pendingSideChatSetup.add(childId);
    (f.gateway as any).desktopRequiredThreads.add(childId);
    await f.send({ type: "thread.open", threadId: childId, requestId: "inspect" });
    expect(f.messages.find(m => m.requestId === "inspect")).toMatchObject({ type: "thread", thread: { thread: { id: childId } } });
    expect(adoptions).toBe(0);
    expect(f.calls.some(call => call.method === "thread/resume")).toBe(false);
  });

  it("returns only side-chat turns and terminates pagination at the inherited cutoff", async () => {
    const f = await fixture(), ledger = await (f.gateway as any).loadSideChatCreations();
    const entry = await ledger.begin(parentId, "history-request");
    await ledger.update(entry.key, { childId, phase: "ready", inheritedTurnId: "ancestor", exitConfirmed: true, roleEvidenceConfirmed: true });
    const original = f.bridge.request.bind(f.bridge);
    f.bridge.request = async (method, params) => method === "thread/turns/list" ? { data: [
      { id: "own", startedAt: 2, items: [{ type: "userMessage", content: [{ type: "text", text: "side question" }] }] },
      { id: "ancestor", startedAt: 1, items: [{ type: "userMessage", content: [{ type: "text", text: "parent question" }] }] },
    ], nextCursor: "older-parent" } : original(method, params);
    await f.send({ type: "thread.history", threadId: childId, requestId: "history", knownTurnIds: ["ancestor"] });
    const message = f.messages.find(m => m.requestId === "history");
    expect(message.turns.map((turn: any) => turn.id)).toEqual(["own"]);
    expect(message.history).toMatchObject({ nextCursor: null, hasMore: false });
  });

  it("does not resurrect an authoritatively deleted attached child from its discovery cache", async () => {
    const f = await fixture();
    await f.send({ type: "thread.open", threadId: parentId });
    expect((f.gateway as any).threadIndex.snapshot().some((thread: any) => thread.id === childId)).toBe(true);
    f.bridge.emit("notification", { method: "thread/deleted", params: { threadId: childId } });
    (f.gateway as any).threadIndexLoadedAt = 0;
    await f.send({ type: "threads.list", requestId: "after-delete" });
    expect(f.messages.find(m => m.requestId === "after-delete").threads.some((thread: any) => thread.id === childId)).toBe(false);
  });

  it("blocks question answers while side-chat role setup is pending", async () => {
    const f = await fixture();
    (f.gateway as any).pendingSideChatSetup.add(childId);
    await f.send({ type: "user-input.answer", threadId: childId, inputId: "pending", clientUserMessageId: "answer", answers: {}, requestId: "answer" });
    expect(f.messages.find(m => m.requestId === "answer")).toMatchObject({ type: "error", code: "sidechat_setup_pending" });
  });

  it.each([false, true])("returns repaired readonly settings with shared-owner mode %s after Desktop applies broader defaults", async sharedOwner => {
    const readonly = { type: "readOnly", networkAccess: false };
    const safety = { sandbox: readonly, approvalPolicy: "on-request", approvalsReviewer: "user", model: "model-test" };
    const source = { ...parent, latestModel: "model-test", currentPermissions: { sandboxPolicy: readonly, approvalPolicy: "on-request", approvalsReviewer: "user" } };
    let current = { ...child, latestModel: "model-test", currentPermissions: { sandboxPolicy: { type: "workspaceWrite" }, approvalPolicy: "on-request", approvalsReviewer: "user" } };
    const desktop = Object.assign(new EventEmitter(), { ready: true, supported: true, canAdopt: true, hasOwner: () => true,
      openConversation: async () => source, adoptConversation: async () => current, getConversation: () => current,
      updateThreadSettings: async () => { current = { ...current, latestThreadSettings: { sandboxPolicy: readonly, activePermissionProfile: null, permissions: null, approvalPolicy: "on-request", approvalsReviewer: "user", model: "model-test" } } as any; },
    });
    const f = await fixture(desktop), ledger = await (f.gateway as any).loadSideChatCreations();
    (f.bridge as any).sharedOwnerMode = sharedOwner;
    const originalRequest = f.bridge.request.bind(f.bridge);
    f.bridge.request = async (method, params) => method === "thread/loaded/list" ? { data: [parentId, childId], nextCursor: null } : originalRequest(method, params);
    const entry = await ledger.begin(parentId, "repair-request");
    await mkdir(join(f.dir, "sessions"));
    const path = join(f.dir, "sessions", `rollout-test-${childId}.jsonl`);
    await writeFile(path, [
      { type: "session_meta", payload: { id: childId } },
      { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: SIDECHAT_DEVELOPER_INSTRUCTIONS }] } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: sideChatBoundary(parentId, entry.createId) }] } },
    ].map(row => JSON.stringify(row)).join("\n") + "\n");
    await ledger.update(entry.key, { childId, phase: "configured", ...(sharedOwner ? { writerMode: "shared-owner", sharedOwnerConfirmed: true } : { exitConfirmed: true }), inheritedTurnId: null, safety, rolloutPath: path });
    await f.send({ type: "thread.sidechat.start", parentThreadId: parentId, clientRequestId: "repair-request", requestId: "repair" });
    expect(f.messages.find(m => m.requestId === "repair")).toMatchObject({ type: "thread", thread: { thread: { currentPermissions: { sandboxPolicy: readonly } } } });
    if (sharedOwner) expect(ledger.findChild(childId)?.exitConfirmed).not.toBe(true);
  });
});
