import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCodexMcp } from "../src/codex-mcp.js";

const original = "018dd1d8-1cd3-7e07-bf24-47c13add3b11";
const branch = "018dd1d8-1cd3-7e07-bf24-47c13add3b12";
const cleanups: Array<() => Promise<void>> = [];

async function connect(request: (method: string, params: unknown) => Promise<unknown>) {
  const mcp = createCodexMcp(request, async () => {});
  const client = new Client({ name: "codex-desktop-mcp-test", version: "1" });
  const [server, peer] = InMemoryTransport.createLinkedPair();
  await mcp.connect(server);
  await client.connect(peer);
  cleanups.push(async () => { await client.close(); await mcp.close(); });
  return (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
}

afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});

describe("Codex Desktop MCP tools", () => {
  it("resumes an unloaded thread on the same server before sending exactly one prompt", async () => {
    let status = "notLoaded";
    const request = vi.fn(async (method: string) => {
      if (method === "thread/resume") status = "idle";
      if (method === "turn/start") return { turn: { id: "test-turn", status: "inProgress" } };
      return { thread: { id: original, status: { type: status } } };
    });
    const call = await connect(request);
    const result = await call("codex_send_message", { threadId: original, prompt: "Continue", waitSeconds: 0 });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ threadId: original, turn: { id: "test-turn" } });
    expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/read", "thread/resume", "thread/read", "turn/start"]);
  });

  it("uses the requested settings when resuming and continuing a saved conversation", async () => {
    let started = false;
    let loaded = false;
    const request = vi.fn(async (method: string, _params: unknown) => {
      if (method === "thread/resume") loaded = true;
      if (method === "turn/start") {
        started = true;
        return { turn: { id: "test-turn", status: "inProgress" } };
      }
      return { thread: { id: original, status: { type: loaded ? "idle" : "notLoaded" },
        model: started ? "gpt-6.2-sol" : "another-model", reasoningEffort: started ? "medium" : "high" } };
    });
    const call = await connect(request);
    const response = await call("codex_send_message", {
      threadId: original, prompt: "Continue", model: "gpt-6.2-sol", effort: "medium", waitSeconds: 0,
    });
    expect(response.structuredContent).toMatchObject({ thread: { id: original, model: "gpt-6.2-sol", reasoningEffort: "medium" } });
    expect(request).toHaveBeenCalledWith("turn/start", expect.objectContaining({ threadId: original, model: "gpt-6.2-sol", effort: "medium" }));
    expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/read", "thread/resume", "thread/read", "turn/start", "thread/read"]);
  });

  it.each(["codex_new_thread", "codex_fork_thread"])("sets model and effort during %s and returns the settings reported by Codex", async (name) => {
    const creationMethod = name === "codex_new_thread" ? "thread/start" : "thread/fork";
    const request = vi.fn(async (method: string, _params: unknown) => {
      if (method === "thread/read") return { thread: { id: original, status: { type: "idle" } } };
      if (method === creationMethod) return { thread: { id: branch }, model: "test-model", modelProvider: "OpenAI", reasoningEffort: "model-specific-effort" };
      if (method === "thread/name/set") return {};
      throw new Error("Unexpected method");
    });
    const call = await connect(request);
    const response = await call(name, {
      ...(name === "codex_new_thread" ? { cwd: process.cwd() } : { threadId: original }),
      model: "test-model", modelProvider: "OpenAI", effort: "model-specific-effort",
    });
    expect(response.structuredContent).toMatchObject({ thread: { id: branch, model: "test-model", modelProvider: "OpenAI", reasoningEffort: "model-specific-effort" } });
    expect(request).toHaveBeenCalledWith(creationMethod, expect.objectContaining({
      model: "test-model", modelProvider: "OpenAI", config: { model_reasoning_effort: "model-specific-effort" },
    }));
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      ...(name === "codex_fork_thread" ? ["thread/read"] : []), creationMethod, "thread/name/set",
    ]);
  });

  it("leaves a busy thread alone and does not retry an uncertain dispatch", async () => {
    let status = "active";
    const request = vi.fn(async (method: string) => {
      if (method === "turn/start") throw new Error("Socket closed");
      return { thread: { id: original, status: { type: status } } };
    });
    const call = await connect(request);
    const args = { threadId: original, prompt: "Continue", waitSeconds: 0 };
    const busy = await call("codex_send_message", args);
    expect(busy.isError).toBe(true);
    expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/read"]);
    status = "idle";
    const pending = await call("codex_send_message", args);
    expect(pending.isError).toBe(true);
    expect(pending.content).toEqual(expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining("Check the conversation list or history") })]));
    expect(request.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(1);
  });

  it("returns the new branch ID even if naming fails after creating it", async () => {
    const request = vi.fn(async (method: string, params: unknown) => {
      if (method === "thread/read") return { thread: { id: original, status: { type: "idle" } } };
      if (method === "thread/fork") return { thread: { id: branch, forkedFromId: original } };
      if (method === "thread/name/set") {
        expect(params).toMatchObject({ threadId: branch });
        throw new Error("Socket closed");
      }
      throw new Error("Unexpected method");
    });
    const call = await connect(request);
    const response = await call("codex_fork_thread", { threadId: original, throughTurnId: "checkpoint" });
    expect(response.structuredContent).toMatchObject({ sourceThreadId: original, thread: { id: branch }, warning: expect.any(String) });
    expect(request).toHaveBeenCalledWith("thread/fork", expect.objectContaining({ threadId: original, lastTurnId: "checkpoint" }));
  });
});
