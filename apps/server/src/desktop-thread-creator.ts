import { AppServerBridge } from "./app-server-bridge.js";
import { buildCodexEnvironment, type ServerConfig } from "./config.js";

export const DESKTOP_DRAFT_NAME = "手机新会话";
type Creator = Pick<AppServerBridge, "start" | "request" | "stopAndWait">;

export async function createDesktopThread(
  config: ServerConfig,
  params: Record<string, unknown>,
  makeCreator: () => Creator = () => new AppServerBridge({
    codexBin: config.codexBin, codexArgs: config.codexArgs,
    env: buildCodexEnvironment(config.codexHome), expectedCodexHome: config.codexHome,
  }),
): Promise<unknown> {
  // Current CLI keeps a writer lease beyond thread/unsubscribe. Use a separate
  // short-lived creator, never stop the shared history/control App Server.
  const creator = makeCreator();
  try {
    await creator.start();
    const result = await creator.request("thread/start", params);
    const thread = (result as { thread?: { id?: unknown } } | null)?.thread;
    if (!thread || typeof thread.id !== "string") throw new Error("Thread creation returned no id.");
    // The supported naming API materializes an empty rollout without a model
    // request or fabricated history. Replace the draft title after first input.
    await creator.request("thread/name/set", { threadId: thread.id, name: DESKTOP_DRAFT_NAME });
    return result;
  } finally {
    // OS process exit is the release confirmation, before any Desktop resume.
    await creator.stopAndWait();
  }
}
