import { describe, expect, it } from 'vitest';
import { hasNewerUpdate, parseUpdateManifest } from '../src/lib/appUpdateManifest';

const release = {
  schemaVersion: 1,
  packageName: 'dev.codexmobile.remote',
  versionCode: 1204,
  versionName: '0.3.8-lee.4',
  apkUrl: 'https://codex.hitlee.de5.net/updates/android/codexremote-1204.apk',
  sha256: 'a'.repeat(64),
  notes: '支持独立在线更新。',
};

describe('independent Android update manifest', () => {
  it('accepts an owned HTTPS release with or without release notes', () => {
    expect(parseUpdateManifest(release)).toEqual(release);
    const { notes: _notes, ...minimal } = release;
    expect(parseUpdateManifest(minimal)).toEqual(minimal);
  });

  it.each([
    'http://codex.hitlee.de5.net/updates/android/app.apk',
    'https://evil.example/updates/android/app.apk',
    'https://codex.hitlee.de5.net.evil.example/updates/android/app.apk',
    'https://codex.hitlee.de5.net:444/updates/android/app.apk',
    'https://user@codex.hitlee.de5.net/updates/android/app.apk',
    'https://codex.hitlee.de5.net/other/app.apk',
    'https://codex.hitlee.de5.net/updates/android/../app.apk',
    'https://codex.hitlee.de5.net/updates/android/%2e%2e/app.apk',
    'https://codex.hitlee.de5.net/updates/android/app.apk?redirect=evil',
    'https://codex.hitlee.de5.net/updates/android/app.apk#fragment',
  ])('rejects untrusted or ambiguous APK URL %s', (apkUrl) => {
    expect(() => parseUpdateManifest({ ...release, apkUrl })).toThrow();
  });

  it.each([
    null, [], {}, { ...release, schemaVersion: 2 },
    { ...release, packageName: 'dev.other.app' },
    ...[0, -1, 1204.5, '1204', 2_100_000_001, Infinity].map((versionCode) => ({ ...release, versionCode })),
    { ...release, versionName: '' }, { ...release, versionName: 'x'.repeat(81) },
    { ...release, sha256: 'a'.repeat(63) }, { ...release, sha256: 'z'.repeat(64) },
    { ...release, notes: ['not text'] }, { ...release, notes: 'x'.repeat(8001) },
  ])('rejects malformed release metadata %#', (value) => {
    expect(() => parseUpdateManifest(value)).toThrow();
  });

  it('normalizes uppercase hashes for native verification', () => {
    expect(parseUpdateManifest({ ...release, sha256: 'A'.repeat(64) })).toEqual(release);
  });

  it('only offers strictly newer version codes, irrespective of version names', () => {
    const manifest = parseUpdateManifest(release);
    expect(hasNewerUpdate(manifest, 1203)).toBe(true);
    expect(hasNewerUpdate(manifest, 1204)).toBe(false);
    expect(hasNewerUpdate(manifest, 1205)).toBe(false);
  });
});
