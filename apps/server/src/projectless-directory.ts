import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Use Desktop's Documents/Codex generated-directory layout for projectless chats. */
export async function createProjectlessDirectory(): Promise<string> {
  const documents = process.platform === 'win32'
    ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); [Environment]::GetFolderPath('MyDocuments')"],
    { encoding: 'utf8', windowsHide: true, timeout: 5000 }).trim()
    : join(homedir(), 'Documents');
  if (!documents) throw new Error('无法获取电脑的文档目录');
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
  const directory = join(documents, 'Codex', date, randomUUID());
  await mkdir(directory, { recursive: true });
  return directory;
}
