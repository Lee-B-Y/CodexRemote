import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({ metadata: new Map<string, string>(), secrets: new Map<string, string>(), failSet: false, failAfterSetOnce: false, afterSet: null as ((key: string, value: string) => void) | null, failMetadata: false, failMetadataOnceKey: '', failRemoveKey: '', writes: [] as string[] }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
  registerPlugin: () => ({
    get: async ({ key }: { key: string }) => ({ value: storage.secrets.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => {
      if (storage.failSet) throw new Error('secure storage unavailable');
      storage.secrets.set(key, value); storage.writes.push(key);
      storage.afterSet?.(key, value);
      if (storage.failAfterSetOnce) { storage.failAfterSetOnce = false; throw new Error('secure commit failed after memory write'); }
    },
    remove: async ({ key }: { key: string }) => { if (key === storage.failRemoveKey) throw new Error('secure delete failed'); storage.secrets.delete(key); },
  }),
}));
vi.mock('@capacitor/preferences', () => ({ Preferences: {
  get: async ({ key }: { key: string }) => ({ value: storage.metadata.get(key) ?? null }),
  set: async ({ key, value }: { key: string; value: string }) => {
    if (storage.failMetadata) throw new Error('metadata storage unavailable');
    if (storage.failMetadataOnceKey === key) { storage.failMetadataOnceKey = ''; throw new Error('alias write failed'); }
    storage.metadata.set(key, value);
  },
  remove: async ({ key }: { key: string }) => { storage.metadata.delete(key); },
} }));

import { activateDeviceProfile, deleteDeviceProfile, loadDeviceConfig, loadDeviceRegistry, saveDeviceProfile } from '../src/lib/configStore';

beforeEach(() => { storage.metadata.clear(); storage.secrets.clear(); storage.writes = []; storage.failSet = false; storage.failAfterSetOnce = false; storage.afterSet = null; storage.failMetadata = false; storage.failMetadataOnceKey = ''; storage.failRemoveKey = ''; });

describe('saved computer profiles', () => {
  it('migrates the existing single connection once with its token and a stable profile id', async () => {
    storage.metadata.set('codex.remote.server-url', 'https://old.example');
    storage.secrets.set('codex.remote.pairing-token', 'old-secret');
    const first = await loadDeviceRegistry();
    expect(first.profiles).toHaveLength(1);
    expect(first.profiles[0]).toMatchObject({ nickname: 'old.example', serverUrl: 'https://old.example' });
    expect(first.activeProfileId).toBe(first.profiles[0]!.id);
    expect(await loadDeviceConfig(first.activeProfileId!)).toMatchObject({ pairingToken: 'old-secret' });
    expect(await loadDeviceRegistry()).toEqual(first);
    expect(storage.secrets.get('codex.remote.pairing-token')).toBe('old-secret');
    expect([...storage.metadata.values()].join('')).not.toContain('old-secret');
  });

  it('stores multiple tokens under separate secure keys while keeping metadata secret-free', async () => {
    const a = await saveDeviceProfile({ nickname: 'Office', serverUrl: 'https://shared.example', pairingToken: 'office-secret' });
    const b = await saveDeviceProfile({ nickname: 'Laptop', serverUrl: 'https://shared.example', pairingToken: 'laptop-secret' });
    expect(a.id).not.toBe(b.id);
    expect((await loadDeviceRegistry()).profiles.map((p) => p.nickname)).toEqual(['Office', 'Laptop']);
    expect(await loadDeviceConfig(a.id)).toMatchObject({ pairingToken: 'office-secret' });
    expect(await loadDeviceConfig(b.id)).toMatchObject({ pairingToken: 'laptop-secret' });
    expect(new Set(storage.writes).size).toBe(2);
    expect([...storage.metadata.values()].join('')).not.toMatch(/office-secret|laptop-secret/);
  });

  it('renames or edits one device without losing another or rewriting an unchanged token', async () => {
    const a = await saveDeviceProfile({ serverUrl: 'https://office.example', pairingToken: 'office-secret' });
    const b = await saveDeviceProfile({ serverUrl: 'https://laptop.example', pairingToken: 'laptop-secret' });
    const writes = storage.writes.length;
    const renamed = await saveDeviceProfile({ ...a, nickname: '工作电脑', pairingToken: 'office-secret' });
    expect(renamed.id).toBe(a.id);
    expect(storage.writes).toHaveLength(writes);
    expect(await loadDeviceConfig(a.id)).toMatchObject({ pairingToken: 'office-secret', credentialId: a.credentialId });
    expect((await loadDeviceRegistry()).profiles.map((p) => p.nickname)).toEqual(['工作电脑', 'laptop.example']);
    await saveDeviceProfile({ ...a, nickname: '工作电脑', serverUrl: 'https://new-office.example', pairingToken: 'updated-secret' });
    expect(await loadDeviceConfig(a.id)).toMatchObject({ serverUrl: 'https://new-office.example', pairingToken: 'updated-secret' });
    expect(await loadDeviceConfig(b.id)).toMatchObject({ serverUrl: 'https://laptop.example', pairingToken: 'laptop-secret' });
  });

  it('activates exactly one device and refreshes the native background compatibility credentials', async () => {
    const a = await saveDeviceProfile({ serverUrl: 'https://a.example', pairingToken: 'a-secret' });
    const b = await saveDeviceProfile({ serverUrl: 'https://b.example', pairingToken: 'b-secret' });
    await activateDeviceProfile(a.id);
    const selected = await activateDeviceProfile(b.id);
    expect(selected).toMatchObject({ id: b.id, pairingToken: 'b-secret' });
    expect((await loadDeviceRegistry()).activeProfileId).toBe(b.id);
    expect(storage.metadata.get('codex.remote.server-url')).toBe('https://b.example');
    expect(storage.secrets.get('codex.remote.pairing-token')).toBe('b-secret');
  });

  it('deletes only the current device and leaves other profiles and their tokens available', async () => {
    const a = await saveDeviceProfile({ serverUrl: 'https://a.example', pairingToken: 'a-secret' });
    const b = await saveDeviceProfile({ serverUrl: 'https://b.example', pairingToken: 'b-secret' });
    await activateDeviceProfile(a.id);
    const remaining = await deleteDeviceProfile(a.id);
    expect(remaining.activeProfileId).toBeNull();
    expect(remaining.profiles.map((p) => p.id)).toEqual([b.id]);
    expect(await loadDeviceConfig(a.id)).toBeNull();
    expect(await loadDeviceConfig(b.id)).toMatchObject({ pairingToken: 'b-secret' });
    expect(storage.secrets.get('codex.remote.pairing-token')).toBeUndefined();
    expect([...storage.secrets.values()]).toEqual(['b-secret']);
    expect(await loadDeviceRegistry()).toEqual(remaining);
  });

  it('rejects invalid edits without damaging the saved device', async () => {
    const a = await saveDeviceProfile({ serverUrl: 'https://a.example', pairingToken: 'a-secret' });
    await expect(saveDeviceProfile({ ...a, serverUrl: 'http://public.example', pairingToken: '' })).rejects.toThrow();
    expect(await loadDeviceConfig(a.id)).toMatchObject({ serverUrl: 'https://a.example', pairingToken: 'a-secret' });
  });

  it('preserves the original connection when secure migration cannot be saved', async () => {
    storage.metadata.set('codex.remote.server-url', 'https://old.example');
    storage.secrets.set('codex.remote.pairing-token', 'old-secret');
    storage.failSet = true;
    await expect(loadDeviceRegistry()).rejects.toThrow('secure storage unavailable');
    expect(storage.secrets.get('codex.remote.pairing-token')).toBe('old-secret');
    storage.failSet = false;
    expect((await loadDeviceRegistry()).profiles).toHaveLength(1);
  });

  it('keeps the legacy token intact when metadata persistence fails during migration', async () => {
    storage.metadata.set('codex.remote.server-url', 'https://old.example');
    storage.secrets.set('codex.remote.pairing-token', 'old-secret');
    storage.failMetadata = true;
    await expect(loadDeviceRegistry()).rejects.toThrow('metadata storage unavailable');
    expect(storage.secrets.get('codex.remote.pairing-token')).toBe('old-secret');
    storage.failMetadata = false;
    expect((await loadDeviceRegistry()).profiles).toHaveLength(1);
  });

  it('serializes simultaneous additions so neither saved device is lost', async () => {
    await Promise.all([
      saveDeviceProfile({ serverUrl: 'https://a.example', pairingToken: 'a-secret' }),
      saveDeviceProfile({ serverUrl: 'https://b.example', pairingToken: 'b-secret' }),
    ]);
    expect((await loadDeviceRegistry()).profiles.map((p) => p.serverUrl)).toEqual(['https://a.example', 'https://b.example']);
  });

  it('restores an existing device token if its metadata edit cannot be persisted', async () => {
    const profile = await saveDeviceProfile({ nickname: 'Office', serverUrl: 'https://a.example', pairingToken: 'old-secret' });
    storage.failMetadata = true;
    await expect(saveDeviceProfile({ ...profile, nickname: 'Changed', pairingToken: 'new-secret' })).rejects.toThrow();
    storage.failMetadata = false;
    expect(await loadDeviceConfig(profile.id)).toMatchObject({ nickname: 'Office', pairingToken: 'old-secret' });
  });

  it('keeps the active native alias while deleting a different saved device', async () => {
    const active = await saveDeviceProfile({ serverUrl: 'https://active.example', pairingToken: 'active-secret' });
    const other = await saveDeviceProfile({ serverUrl: 'https://other.example', pairingToken: 'other-secret' });
    await activateDeviceProfile(active.id);
    expect((await deleteDeviceProfile(other.id)).activeProfileId).toBe(active.id);
    expect(storage.secrets.get('codex.remote.pairing-token')).toBe('active-secret');
    expect(await loadDeviceConfig(active.id)).toMatchObject({ pairingToken: 'active-secret' });
  });

  it('does not overwrite damaged profile metadata using the legacy active alias', async () => {
    await saveDeviceProfile({ serverUrl: 'https://a.example', pairingToken: 'a-secret' });
    const registryKey = [...storage.metadata.keys()].find((key) => key.includes('devices'))!;
    storage.metadata.set(registryKey, '{broken');
    await expect(loadDeviceRegistry()).rejects.toThrow();
    expect(storage.metadata.get(registryKey)).toBe('{broken');
    expect([...storage.secrets.values()]).toEqual(['a-secret']);
  });

  it('restores both native alias credentials and active selection when an activation write fails halfway', async () => {
    const a = await saveDeviceProfile({ serverUrl: 'https://a.example', pairingToken: 'a-secret' });
    const b = await saveDeviceProfile({ serverUrl: 'https://b.example', pairingToken: 'b-secret' });
    await activateDeviceProfile(a.id);
    storage.failMetadataOnceKey = 'codex.remote.server-url';
    await expect(activateDeviceProfile(b.id)).rejects.toThrow('alias write failed');
    expect((await loadDeviceRegistry()).activeProfileId).toBe(a.id);
    expect(storage.secrets.get('codex.remote.pairing-token')).toBe('a-secret');
    expect(storage.metadata.get('codex.remote.server-url')).toBe('https://a.example');
  });

  it('rolls back deletion when secure storage refuses to remove the saved token', async () => {
    const a = await saveDeviceProfile({ serverUrl: 'https://a.example', pairingToken: 'a-secret' });
    await activateDeviceProfile(a.id);
    storage.failRemoveKey = [...storage.secrets.keys()].find((key) => key.includes('device-token'))!;
    await expect(deleteDeviceProfile(a.id)).rejects.toThrow('secure delete failed');
    expect((await loadDeviceRegistry()).activeProfileId).toBe(a.id);
    expect(await loadDeviceConfig(a.id)).toMatchObject({ pairingToken: 'a-secret' });
    expect(storage.secrets.get('codex.remote.pairing-token')).toBe('a-secret');
    expect(storage.metadata.get('codex.remote.server-url')).toBe('https://a.example');
  });

  it('retains the old URL and credential when secure storage writes memory then rejects an edit', async () => {
    const a = await saveDeviceProfile({ serverUrl: 'https://a.example', pairingToken: 'a-secret' });
    storage.failAfterSetOnce = true;
    await expect(saveDeviceProfile({ ...a, serverUrl: 'https://b.example', pairingToken: 'b-secret' })).rejects.toThrow('secure commit failed');
    expect(await loadDeviceConfig(a.id)).toMatchObject({ serverUrl: 'https://a.example', pairingToken: 'a-secret' });
    expect([...storage.secrets.values()]).toEqual(['a-secret']);
    await activateDeviceProfile(a.id);
    expect(storage.metadata.get('codex.remote.server-url')).toBe('https://a.example');
    expect(storage.secrets.get('codex.remote.pairing-token')).toBe('a-secret');
  });

  it('removes an unpublished new-device credential after a write-then-reject failure', async () => {
    storage.failAfterSetOnce = true;
    await expect(saveDeviceProfile({ serverUrl: 'https://new.example', pairingToken: 'new-secret' })).rejects.toThrow('secure commit failed');
    expect((await loadDeviceRegistry()).profiles).toEqual([]);
    expect([...storage.secrets.values()]).toEqual([]);
  });

  it('keeps the published credential readable throughout a token change until metadata commits', async () => {
    const a = await saveDeviceProfile({ serverUrl: 'https://a.example', pairingToken: 'a-secret' });
    const oldKey = [...storage.secrets.keys()][0]!;
    const registryKey = [...storage.metadata.keys()].find((key) => key.includes('devices'))!;
    const originalMetadata = storage.metadata.get(registryKey);
    let observedPublishedToken: string | undefined;
    let observedMetadata: string | undefined;
    storage.afterSet = (_key, value) => {
      if (value === 'b-secret') {
        observedPublishedToken = storage.secrets.get(oldKey);
        observedMetadata = storage.metadata.get(registryKey);
      }
    };
    await saveDeviceProfile({ ...a, serverUrl: 'https://b.example', pairingToken: 'b-secret' });
    expect(observedMetadata).toBe(originalMetadata);
    expect(observedPublishedToken).toBe('a-secret');
    expect(await loadDeviceConfig(a.id)).toMatchObject({ serverUrl: 'https://b.example', pairingToken: 'b-secret' });
    expect(storage.secrets.has(oldKey)).toBe(false);
  });

  it('keeps the published key untouched when the new credential pointer cannot be committed', async () => {
    const a = await saveDeviceProfile({ serverUrl: 'https://a.example', pairingToken: 'a-secret' });
    const oldKey = [...storage.secrets.keys()][0]!;
    storage.failMetadata = true;
    await expect(saveDeviceProfile({ ...a, serverUrl: 'https://b.example', pairingToken: 'b-secret' })).rejects.toThrow('metadata storage unavailable');
    storage.failMetadata = false;
    expect(storage.writes.filter((key) => key === oldKey)).toHaveLength(1);
    expect(await loadDeviceConfig(a.id)).toMatchObject({ serverUrl: 'https://a.example', pairingToken: 'a-secret' });
    expect([...storage.secrets.values()]).toEqual(['a-secret']);
  });

  it('continues reading profiles saved before credential revisions were introduced', async () => {
    storage.metadata.set('codex.remote.devices.v1', JSON.stringify({ version: 1, activeProfileId: 'legacy', profiles: [{ id: 'legacy', nickname: 'Old computer', serverUrl: 'https://old.example' }] }));
    storage.secrets.set('codex.remote.device-token.legacy', 'legacy-secret');
    expect(await loadDeviceConfig('legacy')).toMatchObject({ serverUrl: 'https://old.example', pairingToken: 'legacy-secret' });
    await saveDeviceProfile({ id: 'legacy', serverUrl: 'https://new.example', pairingToken: 'new-secret' });
    expect(await loadDeviceConfig('legacy')).toMatchObject({ serverUrl: 'https://new.example', pairingToken: 'new-secret' });
    expect(storage.secrets.has('codex.remote.device-token.legacy')).toBe(false);
    await deleteDeviceProfile('legacy');
    expect([...storage.secrets.values()]).toEqual([]);
  });
});
