import { describe, expect, it } from "vitest";
import { createDesktopThread, DESKTOP_DRAFT_NAME } from "../src/desktop-thread-creator.js";

describe("short-lived Desktop thread creator", () => {
  it("persists only a draft title and waits for process exit before returning", async () => {
    const calls: string[] = [];
    let confirmExit!: () => void;
    const exited = new Promise<void>(r => { confirmExit = r; });
    const result = { thread: { id: "new-thread" } };
    let returned = false;
    const creating = createDesktopThread({} as never, { cwd: "D:\\test" }, () => ({
      start: async () => { calls.push("start"); },
      request: async (method, params) => {
        calls.push(method);
        if (method === "thread/name/set") expect(params).toEqual({ threadId: "new-thread", name: DESKTOP_DRAFT_NAME });
        return method === "thread/start" ? result : {};
      },
      stopAndWait: async () => { calls.push("stop"); await exited; },
    })).then(value => { returned = true; return value; });
    await new Promise(r => setTimeout(r, 10));
    expect(calls).toEqual(["start", "thread/start", "thread/name/set", "stop"]);
    expect(returned).toBe(false);
    confirmExit(); expect(await creating).toBe(result);
  });

  it("closes its own process after persistence failure without returning a draft", async () => {
    let stopped = false;
    await expect(createDesktopThread({} as never, {}, () => ({
      start: async () => {}, request: async method => {
        if (method === "thread/start") return { thread: { id: "new-thread" } };
        throw new Error("persist failed");
      }, stopAndWait: async () => { stopped = true; },
    }))).rejects.toThrow("persist failed");
    expect(stopped).toBe(true);
  });

  it("refuses handoff if process exit cannot be confirmed", async () => {
    await expect(createDesktopThread({} as never, {}, () => ({
      start: async () => {}, request: async method => method === "thread/start" ? { thread: { id: "new-thread" } } : {},
      stopAndWait: async () => { throw new Error("exit not confirmed"); },
    }))).rejects.toThrow("exit not confirmed");
  });
});
