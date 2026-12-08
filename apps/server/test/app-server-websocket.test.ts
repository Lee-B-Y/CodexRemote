import { afterEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { once } from "node:events";
import { AppServerBridge } from "../src/app-server-bridge.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });
async function fixture(home = "C:\\isolated\\.codex") {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 }); await once(server, "listening");
  cleanup.push(async () => { for (const client of server.clients) client.terminate(); await new Promise<void>(done => server.close(() => done())); });
  const calls: any[] = [];
  server.on("connection", socket => socket.on("message", raw => {
    const value = JSON.parse(String(raw)); calls.push(value);
    if (value.method === "initialize") socket.send(JSON.stringify({ id: value.id, result: { codexHome: home } }));
    else if (value.method === "echo") socket.send(JSON.stringify({ id: value.id, result: value.params }));
  }));
  const url = `ws://127.0.0.1:${(server.address() as { port: number }).port}`;
  const bridge = new AppServerBridge({ codexBin: "must-not-spawn-shared-owner", websocketUrl: url, expectedCodexHome: home, restartDelayMs: 20, requestTimeoutMs: 1_000 });
  cleanup.push(() => bridge.stop());
  return { server, bridge, calls, url };
}
describe("shared-owner App Server connection", () => {
  it("maps requests and events over WebSocket without owning the shared process", async () => {
    const { server, bridge, calls, url } = await fixture();
    await bridge.start(); expect(bridge.ready).toBe(true); expect(bridge.sharedOwnerMode).toBe(true);
    expect(await bridge.request("echo", { childId: "one" })).toEqual({ childId: "one" });
    expect(calls[0]).toMatchObject({ method: "initialize", params: { capabilities: { experimentalApi: true } } });
    const notification = once(bridge, "notification"), serverRequest = once(bridge, "serverRequest");
    const peer = [...server.clients][0]!;
    peer.send(JSON.stringify({ method: "thread/started", params: { thread: { id: "one" } } }));
    peer.send(JSON.stringify({ id: "approval-one", method: "item/requestApproval", params: { threadId: "one" } }));
    expect((await notification)[0].method).toBe("thread/started");
    expect((await serverRequest)[0].id).toBe("approval-one");
    await bridge.stopAndWait(); expect(bridge.ready).toBe(false);
    const survivor = new WebSocket(url); await once(survivor, "open");
    const response = once(survivor, "message"); survivor.send(JSON.stringify({ id: 9, method: "echo", params: { alive: true } }));
    expect(JSON.parse(String((await response)[0]))).toMatchObject({ id: 9, result: { alive: true } }); survivor.terminate();
  });
  it("rejects in-flight requests on disconnect and reconnects without replaying them", async () => {
    const { server, bridge, calls } = await fixture(); await bridge.start();
    const received = once([...server.clients][0]!, "message");
    const pending = expect(bridge.request("pending-mutation", {})).rejects.toThrow(/closed|disconnect/);
    await received;
    const offline = once(bridge, "offline"), reconnected = once(bridge, "ready");
    [...server.clients][0]!.terminate(); await offline; await pending; await reconnected;
    expect(await bridge.request("echo", { connected: true })).toEqual({ connected: true });
    expect(calls.filter(call => call.method === "pending-mutation")).toHaveLength(1);
  });
  it("rejects a different CODEX_HOME without a stdio fallback", async () => {
    const { url } = await fixture();
    const bridge = new AppServerBridge({ codexBin: "must-not-spawn", websocketUrl: url, expectedCodexHome: "C:\\other" }); cleanup.push(() => bridge.stop());
    await expect(bridge.start()).rejects.toThrow(/unexpected CODEX_HOME/); expect(bridge.ready).toBe(false);
  });
});
