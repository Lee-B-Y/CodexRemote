import { describe, expect, it } from "vitest";
import { DesktopIpcBridge } from "../src/desktop-ipc-bridge.js";
import { desktopThreadUri } from "../src/desktop-thread-launcher.js";

const id = "01a1f1c1-2cbd-7dc2-8f56-914a399b29fd";

describe("Desktop thread handoff", () => {
  it("does not echo repeated follower announcements or treat a peer follower as the writer", () => {
    const desktop = new DesktopIpcBridge(true);
    const internal = desktop as any, sent: any[] = [];
    internal.clientId = "bridge"; internal.socket = { writable: true }; internal.write = (f: any) => sent.push(f);
    const follower = { type: "broadcast", method: "thread-stream-following-changed", version: 1, sourceClientId: "peer-bridge", params: { conversationId: id, following: true } };
    internal.handleFrame(follower); internal.handleFrame(follower); internal.handleFrame(follower);
    expect(sent.filter(f => f.method === "thread-stream-following-changed")).toHaveLength(1);
    expect(desktop.hasOwner(id)).toBe(false);
    expect(desktop.isControlStateUncertain(id)).toBe(false);
  });
  it("only builds the installed Desktop thread route from a UUID", () => {
    expect(desktopThreadUri(id)).toBe(`codex://threads/${id}`);
    for (const bad of ["../new", `${id}?prompt=run`, `';calc;'`, ""]) expect(() => desktopThreadUri(bad)).toThrow();
  });

  it("requires a real owner snapshot after opening the Desktop route", async () => {
    const opened: string[] = [];
    let internal: any;
    const desktop = new DesktopIpcBridge(true, "\\\\.\\pipe\\codex-ipc", "win32", async threadId => {
      opened.push(threadId);
      expect(desktop.isControlStateUncertain(id)).toBe(true);
      internal.handleFrame({ type: "broadcast", method: "thread-stream-state-changed", version: 13, sourceClientId: "desktop", params: {
        conversationId: id, change: { type: "snapshot", revision: 1, conversationState: { id, turns: [], threadRuntimeStatus: { type: "idle" } } },
      } });
    });
    internal = desktop as any; internal.clientId = "bridge"; internal.socket = { writable: true }; internal.write = () => {};
    expect(await desktop.adoptConversation(id, 50)).toMatchObject({ id });
    expect(opened).toEqual([id]); expect(desktop.hasOwner(id)).toBe(true);
    await desktop.adoptConversation(id, 50); expect(opened).toHaveLength(1);
  });

  it("remains uncertain when the route opens but Desktop does not claim the thread", async () => {
    const desktop = new DesktopIpcBridge(true, "\\\\.\\pipe\\codex-ipc", "win32", async () => {});
    const internal = desktop as any; internal.clientId = "bridge"; internal.socket = { writable: true }; internal.write = () => {};
    expect(await desktop.adoptConversation(id, 10)).toBeNull();
    expect(desktop.isControlStateUncertain(id)).toBe(true);
    expect(desktop.hasOwner(id)).toBe(false);
  });
});
