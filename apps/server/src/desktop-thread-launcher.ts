import { execFile } from "node:child_process";
import { join } from "node:path";

export function desktopThreadUri(threadId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(threadId))
    throw new Error("Invalid Desktop thread id.");
  return `codex://threads/${threadId}`;
}

// Use the registered Desktop route; no private GUI RPC, synthetic owner or
// shell command built from task text. The Desktop may show the new thread.
export async function openWindowsDesktopThread(threadId: string): Promise<void> {
  const uri = desktopThreadUri(threadId);
  if (process.platform !== "win32") throw new Error("Desktop thread handoff is supported on Windows only.");
  await new Promise<void>((resolve, reject) => {
    execFile(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "rundll32.exe"),
      ["url.dll,FileProtocolHandler", uri], { windowsHide: true, timeout: 10_000 }, error => error ? reject(error) : resolve());
  });
}
