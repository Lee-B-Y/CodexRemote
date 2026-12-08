export const UPDATE_MANIFEST_URL = 'https://codex.hitlee.de5.net/updates/android/latest.json';
export const UPDATE_PACKAGE_NAME = 'dev.codexmobile.remote';

export interface AndroidUpdateManifest {
  schemaVersion: 1;
  packageName: typeof UPDATE_PACKAGE_NAME;
  versionCode: number;
  versionName: string;
  apkUrl: string;
  sha256: string;
  notes?: string;
}

export function parseUpdateManifest(value: unknown): AndroidUpdateManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('更新清单格式无效');
  const entry = value as Record<string, unknown>;
  if (entry.schemaVersion !== 1 || entry.packageName !== UPDATE_PACKAGE_NAME
    || typeof entry.versionCode !== 'number' || !Number.isInteger(entry.versionCode)
    || entry.versionCode < 1 || entry.versionCode > 2_100_000_000
    || typeof entry.versionName !== 'string' || !entry.versionName.trim() || entry.versionName.length > 80
    || typeof entry.sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(entry.sha256)
    || (entry.notes !== undefined && (typeof entry.notes !== 'string' || entry.notes.length > 8000))) {
    throw new Error('更新清单版本、包名或校验值无效');
  }
  // Deliberately accept a simple, canonical path only: no credentials, ports, query,
  // fragments, escapes or traversal. The native downloader repeats this check.
  if (typeof entry.apkUrl !== 'string'
    || !/^https:\/\/codex\.hitlee\.de5\.net\/updates\/android\/[A-Za-z0-9][A-Za-z0-9._-]*\.apk$/.test(entry.apkUrl)) {
    throw new Error('更新 APK 地址不在可信更新目录');
  }
  return {
    schemaVersion: 1,
    packageName: UPDATE_PACKAGE_NAME,
    versionCode: entry.versionCode,
    versionName: entry.versionName,
    apkUrl: entry.apkUrl,
    sha256: entry.sha256.toLowerCase(),
    ...(entry.notes === undefined ? {} : { notes: entry.notes as string }),
  };
}

export function hasNewerUpdate(manifest: AndroidUpdateManifest, currentVersionCode: number): boolean {
  return Number.isInteger(currentVersionCode) && currentVersionCode > 0 && manifest.versionCode > currentVersionCode;
}
