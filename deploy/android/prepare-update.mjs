/** Prepare static files only. Does not build, sign, upload or install anything. */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  apk: { type: 'string' }, 'version-code': { type: 'string' }, 'version-name': { type: 'string' },
  notes: { type: 'string' }, output: { type: 'string' }, help: { type: 'boolean' },
} });
if (values.help) {
  console.log('node deploy/android/prepare-update.mjs --apk <signed.apk> --version-code <1204> --version-name <0.3.8-lee.4> [--notes <text>] [--output <directory>]');
  process.exit(0);
}
const versionCode = Number(values['version-code']);
const versionName = values['version-name'];
if (!values.apk || !Number.isInteger(versionCode) || versionCode < 1 || versionCode > 2_100_000_000
    || !versionName?.trim() || versionName.length > 80 || (values.notes?.length ?? 0) > 8000) {
  throw new Error('Provide a signed APK, positive Android version code, version name (1–80 characters), and optional notes (at most 8000 characters).');
}
const project = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const output = resolve(values.output ?? resolve(project, 'apps/mobile/artifacts/updates'));
const bytes = await readFile(resolve(values.apk));
if (!bytes.length || bytes.length > 160 * 1024 * 1024) throw new Error('APK must be between 1 byte and 160 MiB.');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const fileName = `codexremote-${versionCode}-${sha256.slice(0, 12)}.apk`;
const manifest = {
  schemaVersion: 1, packageName: 'dev.codexmobile.remote', versionCode, versionName,
  apkUrl: `https://codex.hitlee.de5.net/updates/android/${fileName}`, sha256,
  ...(values.notes === undefined ? {} : { notes: values.notes }),
};
await mkdir(output, { recursive: true });
let existing;
try { existing = JSON.parse(await readFile(resolve(output, 'latest.json'), 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
if (existing && (existing.versionCode > versionCode || (existing.versionCode === versionCode && existing.sha256 !== sha256))) {
  throw new Error('Refusing to replace an equal or newer release with a different APK. Increment versionCode.');
}
await copyFile(resolve(values.apk), resolve(output, fileName));
const temporary = resolve(output, `latest.${process.pid}.tmp`);
await writeFile(temporary, JSON.stringify(manifest, null, 2) + '\n');
await rename(temporary, resolve(output, 'latest.json'));
console.log(JSON.stringify({ output, manifest, apk: resolve(output, fileName) }, null, 2));
