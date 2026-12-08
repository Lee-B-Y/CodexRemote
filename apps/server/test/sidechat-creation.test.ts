import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SideChatCreationStore, createDesktopSideChat as createActual, createSharedOwnerSideChat, verifySideChatHandoff, reconcileSourceWriterForkRejection } from "../src/sidechat-creation.js";

const parentId = "01a1f810-35c2-7f52-a25c-2185875bec4b";
const childId = "01a1f810-399b-7641-a0f3-faf8f80330d7";
const paths: string[] = [];
afterEach(async () => { for (const path of paths.splice(0)) await rm(path, { recursive: true, force: true }); });
async function store() { const path = await mkdtemp(join(tmpdir(), "sidechat-")); paths.push(path); return { file: join(path, "creations.json"), state: await SideChatCreationStore.create(join(path, "creations.json")) }; }
const parent = { id: parentId, cwd: "C:\\project", historyMode: "paginated", ephemeral: false };
const permissions = { approvalPolicy: "on-request", approvalsReviewer: "auto_review", sandbox: { type: "read-only" }, runtimeWorkspaceRoots: ["C:\\project"] };
const child = { id: childId, attachedToThreadId: parentId, historyMode: "paginated", ephemeral: false, cwd: "C:\\project" };
const response = { thread: child, ...permissions, model: "model-test" };
const config = { codexBin: "unused", codexArgs: [], codexHome: "unused" } as any;
const context = { ...parent, latestModel: "model-test", currentPermissions: { ...permissions, sandboxPolicy: permissions.sandbox, sandbox: undefined } };
const createDesktopSideChat = (config: any, parent: string, id: string, store: SideChatCreationStore, deps: any) => createActual(config, parent, id, store, { parentContext: context, verifyEvidence: async () => true, ...deps });

describe("durable side chat creation", () => {
  it.each(["forked", "fork-sent"])("recovers an unused idle shared child after %s even when Desktop has opened it", async phase => {
    const { state } = await store(), calls: string[] = [];
    const entry = await state.begin(parentId, `shared-recovery-${phase}`);
    const savedChild = { ...child, threadSource: entry.source, status: { type: "idle" } };
    await state.update(entry.key, { phase: phase as any, writerMode: "shared-owner", ...(phase === "forked" ? { childId } : {}) });
    const result = await createSharedOwnerSideChat(config, parentId, `shared-recovery-${phase}`, state, {
      parentContext: context, isDesktopOwned: () => true, verifyEvidence: async () => true, verifyUnusedChild: async () => true,
      request: async (method, params) => {
        calls.push(method);
        if (method === "thread/loaded/list") return { data: [parentId, childId] };
        if (method === "thread/list") return { data: [savedChild] };
        if (method === "thread/read") return { thread: params.threadId === parentId ? parent : savedChild };
        if (method === "thread/resume") return { ...response, thread: savedChild };
        if (method === "thread/turns/list") return { data: [] };
        return {};
      },
    });
    expect(result.thread.id).toBe(childId);
    expect(calls.filter(method => method === "thread/fork")).toHaveLength(0);
    expect(calls.filter(method => method === "thread/inject_items")).toHaveLength(1);
    expect(state.findChild(childId)).toMatchObject({ phase: "configured", roleEvidenceConfirmed: true, sharedOwnerConfirmed: true });
  });

  it.each(["active", "completed-own-turn"])("keeps shared recovery paused for %s", async stateName => {
    const { state } = await store(), calls: string[] = [], requestId = `unsafe-${stateName}`;
    const entry = await state.begin(parentId, requestId); await state.update(entry.key, { phase: "forked", childId, writerMode: "shared-owner" });
    await expect(createSharedOwnerSideChat(config, parentId, requestId, state, {
      parentContext: context, isDesktopOwned: () => true, verifyUnusedChild: async () => stateName !== "completed-own-turn",
      request: async (method, params) => {
        calls.push(method);
        if (method === "thread/loaded/list") return { data: [parentId, childId] };
        return { thread: params.threadId === parentId ? parent : { ...child, threadSource: entry.source, status: { type: stateName === "active" ? "active" : "idle" } } };
      },
    })).rejects.toMatchObject({ code: "sidechat_setup_pending" });
    expect(calls.some(method => method === "thread/resume" || method === "thread/inject_items")).toBe(false);
  });

  it("creates through the shared source owner without starting or stopping another process", async () => {
    const { state } = await store(), calls: string[] = [];
    const deps = {
      parentContext: context, verifyEvidence: async () => true, isDesktopOwned: () => true,
      makeCreator: () => { throw Error("must not create a second process"); },
      request: async (method: string, params: any) => {
        calls.push(method);
        if (method === "thread/loaded/list") return { data: [parentId, childId], nextCursor: null };
        if (method === "thread/fork") return response;
        if (method === "thread/turns/list") return { data: [] };
        if (method === "thread/read") return { thread: params.threadId === parentId ? parent : child };
        return {};
      },
    };
    const result = await createSharedOwnerSideChat(config, parentId, "shared-source", state, deps);
    expect(result.thread.id).toBe(childId);
    expect(state.findChild(childId)).toMatchObject({ writerMode: "shared-owner", sharedOwnerConfirmed: true, roleEvidenceConfirmed: true });
    expect(state.findChild(childId)?.exitConfirmed).not.toBe(true);
    expect(calls.filter(method => method === "thread/fork")).toHaveLength(1);
    expect(calls.some(method => method.startsWith("turn/"))).toBe(false);
    await createSharedOwnerSideChat(config, parentId, "shared-source", state, deps);
    expect(calls.filter(method => method === "thread/fork")).toHaveLength(1);
  });

  it("requires the Desktop-owned source to be loaded in the selected shared server before forking", async () => {
    const { state } = await store();
    await expect(createSharedOwnerSideChat(config, parentId, "other-server", state, {
      parentContext: context, request: async method => method === "thread/loaded/list" ? { data: [] } : { thread: parent },
    })).rejects.toMatchObject({ code: "sidechat_shared_owner_unverified" });
    expect(state.findRequest("other-server")?.phase).toBe("reserved");
  });

  it("refuses to acquire a Desktop-owned parent through another process", async () => {
    const { state } = await store();
    await expect(createDesktopSideChat(config, parentId, "owned-source", state, {
      request: async () => ({ thread: parent }), isDesktopOwned: (id: string) => id === parentId,
      makeCreator: () => { throw Error("must not start another writer"); },
    })).rejects.toMatchObject({ code: "sidechat_source_owned" });
    expect(state.findRequest("owned-source")?.phase).toBe("reserved");
  });

  it("recovers a definitively rejected fork only after a complete empty identity scan", async () => {
    const { state } = await store();
    const entry = await state.begin(parentId, "source-rejected");
    await state.update(entry.key, { phase: "fork-sent" });
    await expect(reconcileSourceWriterForkRejection(state, "source-rejected", Error("request timed out"), async () => ({ data: [], nextCursor: null }))).resolves.toBe(false);
    expect(state.findRequest("source-rejected")?.phase).toBe("fork-sent");
    await expect(reconcileSourceWriterForkRejection(state, "source-rejected", Error(`thread ${parentId} already has an active writer (-32600)`), async () => ({ data: [], nextCursor: null }))).resolves.toBe(true);
    expect(state.findRequest("source-rejected")).toMatchObject({ phase: "reserved", sourceWriterRejected: true });
  });

  it("inherits fork configuration, injects role and boundary without a model turn, then exits the writer", async () => {
    const { state } = await store();
    const calls: { method: string; params?: any }[] = [];
    const creator = { start: async () => { calls.push({ method: "start" }); }, stopAndWait: async () => { calls.push({ method: "exit" }); }, request: async (method: string, params: any) => { calls.push({ method, params }); return method === "thread/fork" ? response : method === "thread/turns/list" ? { data: [{ id: "last-inherited-turn" }] } : {}; } };
    const result = await createDesktopSideChat(config, parentId, "request-one", state, {
      request: async () => ({ thread: parent }), makeCreator: () => creator,
    });
    expect(result.thread.id).toBe(childId);
    expect(calls.map(call => call.method)).toEqual(["start", "thread/fork", "thread/turns/list", "thread/inject_items", "exit"]);
    expect(state.findChild(childId)?.inheritedTurnId).toBe("last-inherited-turn");
    expect(calls[1]?.params).toMatchObject({ threadId: parentId, attachToSource: true, excludeTurns: true });
    expect(calls[1]?.params).not.toHaveProperty("deferGoalContinuation");
    expect(calls[1]?.params).not.toHaveProperty("developerInstructions");
    expect(calls[1]?.params).toMatchObject({ approvalPolicy: "on-request", approvalsReviewer: "auto_review", sandbox: "read-only", model: "model-test" });
    expect(calls[3]?.params.items).toMatchObject([
      { type: "message", role: "developer", content: [{ type: "input_text", text: expect.stringContaining("Sub-agents are off-limits") }] },
      { type: "message", role: "user", content: [{ type: "input_text", text: expect.stringContaining(`"threadId":"${parentId}"`) }] },
    ]);
    const again = await createDesktopSideChat(config, parentId, "request-one", state, { request: async () => ({ thread: child }), makeCreator: () => { throw Error("must not create another writer"); } });
    expect(again.thread.id).toBe(childId);
  });

  it("reconciles a lost fork result after restart using its unique persisted source, without another fork", async () => {
    const { file, state } = await store();
    const record = await state.begin(parentId, "request-lost");
    await state.update(record.key, { phase: "fork-sent" });
    const reopened = await SideChatCreationStore.create(file);
    const calls: string[] = [];
    const result = await createDesktopSideChat(config, parentId, "request-lost", reopened, {
      request: async method => method === "thread/list" ? { data: [{ ...child, threadSource: record.source }], nextCursor: null } : { thread: parent },
      makeCreator: () => ({ start: async () => {}, stopAndWait: async () => {}, request: async method => { calls.push(method); return method === "thread/resume" ? response : method === "thread/turns/list" ? { data: [] } : {}; } }),
    });
    expect(result.thread.id).toBe(childId);
    expect(calls).toEqual(["thread/resume", "thread/turns/list", "thread/inject_items"]);
  });

  it("keeps unknown fork outcomes unknown and rejects reusing an id for a different parent", async () => {
    const { state } = await store();
    const record = await state.begin(parentId, "unknown"); await state.update(record.key, { phase: "fork-sent" });
    await expect(createDesktopSideChat(config, parentId, "unknown", state, { request: async method => method === "thread/list" ? { data: [], nextCursor: null } : { thread: parent }, makeCreator: () => { throw Error("must not fork"); } })).rejects.toMatchObject({ code: "sidechat_creation_unknown" });
    await expect(state.begin(childId, "unknown")).rejects.toMatchObject({ code: "idempotency_conflict" });
  });

  it("recovers an accepted injection after restart without appending a second role boundary", async () => {
    const { file, state } = await store();
    await expect(createDesktopSideChat(config, parentId, "lost-injection", state, {
      request: async () => ({ thread: parent }),
      makeCreator: () => ({ start: async () => {}, stopAndWait: async () => {}, request: async method => {
        if (method === "thread/fork") return response;
        if (method === "thread/turns/list") return { data: [] };
        throw Error("injection response lost");
      } }),
    })).rejects.toThrow("injection response lost");
    const saved = state.findChild(childId)!;
    expect(saved.phase).toBe("setup-sent");
    const reopened = await SideChatCreationStore.create(file);
    const result = await createDesktopSideChat(config, parentId, "lost-injection", reopened, {
      request: async method => method === "thread/items/list"
        ? { data: [{ item: { type: "userMessage", content: [{ text: `CodexRemote creation identity: ${saved.createId}` }] } }], nextCursor: null }
        : { thread: child },
      makeCreator: () => { throw Error("must not inject twice"); },
    });
    expect(result.thread.id).toBe(childId);
    expect(reopened.findChild(childId)?.phase).toBe("configured");
  });

  it("does not treat setup persistence as proof that the writer exited", async () => {
    const { state } = await store();
    await expect(createDesktopSideChat(config, parentId, "exit-lost", state, {
      request: async () => ({ thread: parent }),
      makeCreator: () => ({ start: async () => {}, stopAndWait: async () => { throw Error("exit unconfirmed"); }, request: async method => method === "thread/fork" ? response : method === "thread/turns/list" ? { data: [] } : {} }),
    })).rejects.toThrow("exit unconfirmed");
    expect(state.findChild(childId)?.exitConfirmed).not.toBe(true);
    const calls: string[] = [];
    await createDesktopSideChat(config, parentId, "exit-lost", state, {
      request: async () => ({ thread: child }),
      makeCreator: () => ({ start: async () => {}, stopAndWait: async () => { calls.push("exit"); }, request: async method => { calls.push(method); return response; } }),
    });
    expect(calls).toEqual(["thread/resume", "exit"]);
    expect(state.findChild(childId)?.exitConfirmed).toBe(true);
  });

  it("rejects legacy history before delivery and refuses a wider handoff permission set", async () => {
    const { state } = await store();
    await expect(createDesktopSideChat(config, parentId, "legacy", state, { request: async () => ({ thread: { ...parent, historyMode: "legacy" } }), makeCreator: () => { throw Error("must not create writer"); } })).rejects.toMatchObject({ code: "sidechat_unsupported" });
    expect(verifySideChatHandoff(response, { ...child, latestModel: "model-test", currentPermissions: { approvalPolicy: "on-request", approvalsReviewer: "auto_review", sandboxPolicy: { type: "read-only" }, runtimeWorkspaceRoots: ["C:\\project"] } })).toBe(true);
    expect(verifySideChatHandoff(response, { ...child, currentPermissions: { approvalPolicy: "never", approvalsReviewer: "user", sandboxPolicy: { type: "danger-full-access" } } })).toBe(false);
  });

  it("requires a trustworthy parent permission baseline before creating a writer", async () => {
    const { state } = await store();
    await expect(createActual(config, parentId, "missing-config", state, { request: async () => ({ thread: parent }), makeCreator: () => { throw Error("must not create writer"); } })).rejects.toMatchObject({ code: "sidechat_parent_config_unknown" });
  });

  it("rejects a fork that changes the parent's explicitly selected reasoning effort", async () => {
    const { state } = await store();
    await expect(createDesktopSideChat(config, parentId, "effort-mismatch", state, {
      parentContext: { ...context, latestReasoningEffort: "high" }, request: async () => ({ thread: parent }),
      makeCreator: () => ({ start: async () => {}, stopAndWait: async () => {}, request: async () => ({ ...response, reasoningEffort: "low" }) }),
    })).rejects.toMatchObject({ code: "sidechat_parent_permissions_changed" });
  });

  it("copies the parent's confirmed next-turn readonly choice instead of stale running permissions", async () => {
    const { state } = await store();
    const next = { ...context, currentPermissions: { ...context.currentPermissions, sandboxPolicy: { type: "workspaceWrite" }, activePermissionProfile: { id: ":workspace", extends: null } },
      latestThreadSettings: { sandboxPolicy: permissions.sandbox, activePermissionProfile: null, permissions: null, approvalPolicy: "on-request", approvalsReviewer: "auto_review", model: "model-test", effort: "high" } };
    const result = await createDesktopSideChat(config, parentId, "next-settings", state, {
      parentContext: next, request: async () => ({ thread: parent }),
      makeCreator: () => ({ start: async () => {}, stopAndWait: async () => {}, request: async method => method === "thread/fork" ? { ...response, reasoningEffort: "high" } : method === "thread/turns/list" ? { data: [] } : {} }),
    });
    expect(result.safety).toMatchObject({ sandbox: { type: "read-only" }, reasoningEffort: "high" });
  });

  it("accepts confirmed future readonly settings for an idle child and rejects an active broader turn", () => {
    const desktop = { ...child, latestModel: "model-test", latestReasoningEffort: "low", threadRuntimeStatus: { type: "idle" },
      currentPermissions: { ...context.currentPermissions, sandboxPolicy: { type: "workspaceWrite" }, activePermissionProfile: { id: ":workspace", extends: null } },
      latestThreadSettings: { sandboxPolicy: permissions.sandbox, activePermissionProfile: null, permissions: null, approvalPolicy: "on-request", approvalsReviewer: "auto_review", model: "model-test", effort: "high" } };
    expect(verifySideChatHandoff({ ...response, reasoningEffort: "high" }, desktop)).toBe(true);
    expect(verifySideChatHandoff({ ...response, reasoningEffort: "high" }, { ...desktop, threadRuntimeStatus: { type: "active" } })).toBe(false);
  });
});
