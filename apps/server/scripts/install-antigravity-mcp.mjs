import { copyFile, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const config = join(homedir(), ".gemini", "config", "mcp_config.json");
const entrypoint = fileURLToPath(new URL("../dist/codex-mcp.js", import.meta.url));
const name = "codex-desktop";

async function install() {
  await stat(entrypoint);
  // An empty file is normal before the first Antigravity MCP is installed.
  const raw = await readFile(config, "utf8");
  const contents = raw.replace(/^\uFEFF/, "").trim();
  const parsed = contents ? JSON.parse(contents) : {};
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Unexpected Antigravity configuration format.");
  const servers = parsed.mcpServers ?? {};
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) throw new Error("Unexpected mcpServers format.");

  const entry = { command: process.execPath, args: [entrypoint] };
  if (Object.hasOwn(servers, name)) {
    const existing = servers[name];
    if (existing.command !== entry.command || JSON.stringify(existing.args) !== JSON.stringify(entry.args)) {
      throw new Error("An MCP server named codex-desktop is already configured with a different command.");
    }
    console.log("Already configured:", config);
    return;
  }

  parsed.mcpServers = { ...servers, [name]: entry };
  const backup = config + ".codex-desktop-" + randomUUID() + ".bak";
  const temporary = backup + ".tmp";
  await copyFile(config, backup);
  try {
    await writeFile(temporary, JSON.stringify(parsed, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    if (await readFile(config, "utf8") !== raw) throw new Error("Antigravity configuration changed during installation. Run the installer again.");
    await rename(temporary, config);
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
  console.log("Configured:", config);
  console.log("Backup:", backup);
}

install().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
