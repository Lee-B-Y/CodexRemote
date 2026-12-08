import { Capacitor, registerPlugin } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';


interface SecureTokenPluginApi {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}

const SecureTokenPlugin = registerPlugin<SecureTokenPluginApi>('SecureToken');

// Open-source builds must never ship a maintainer-specific endpoint.
export const DEFAULT_SERVER_URL = '';

const SERVER_URL_KEY = 'codex.remote.server-url';
const PAIRING_TOKEN_KEY = 'codex.remote.pairing-token';
const DEVICES_KEY = 'codex.remote.devices.v1';
const deviceTokenKey = (id: string, credentialId?: string) => `codex.remote.device-token.${id}${credentialId ? `.${credentialId}` : ''}`;

export interface RemoteConfig {
  serverUrl: string;
  pairingToken: string;
}

export interface DeviceProfile {
  id: string;
  nickname: string;
  serverUrl: string;
  credentialId?: string;
}

export interface DeviceRegistry {
  profiles: DeviceProfile[];
  activeProfileId: string | null;
}

export interface RemoteDeviceConfig extends DeviceProfile, RemoteConfig {}
export interface DeviceProfileDraft extends RemoteConfig { id?: string; nickname?: string }

let storageOperation: Promise<unknown> = Promise.resolve();
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const next = storageOperation.then(operation, operation);
  storageOperation = next.catch(() => undefined);
  return next;
}

export function normalizeServerUrl(input: string): string {
  let value = input.trim();
  if (!value) return '';
  if (!/^[a-z]+:\/\//i.test(value)) value = `http://${value}`;
  return value.replace(/\/+$/, '');
}

function isAllowedCleartextHost(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '10.0.2.2' || hostname === '[::1]') return true;
  const parts = hostname.split('.').map(Number);
  if (parts.length !== 4 || !parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)) return false;
  const [first, second] = parts;
  return first === 10
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168)
    || (first === 100 && second >= 64 && second <= 127);
}

export function toWebSocketUrl(serverUrl: string): string {
  const normalized = normalizeServerUrl(serverUrl);
  const url = new URL(normalized);
  url.protocol = url.protocol === 'https:' ? 'wss:' : url.protocol === 'http:' ? 'ws:' : url.protocol;
  if (!/^wss?:$/.test(url.protocol)) throw new Error('服务器地址必须使用 http、https、ws 或 wss');
  if (url.protocol === 'ws:' && !isAllowedCleartextHost(url.hostname)) {
    throw new Error('明文 ws:// 只允许 localhost、Android 模拟器、RFC1918 私有局域网或 Tailscale 100.64.0.0/10 地址；其他地址必须使用 https/wss');
  }
  url.pathname = '/ws';
  url.search = '';
  url.hash = '';
  return url.toString();
}

async function getSecureToken(key: string): Promise<string> {
  if (!Capacitor.isNativePlatform()) return globalThis.localStorage?.getItem(key) ?? '';
  return (await SecureTokenPlugin.get({ key })).value ?? '';
}

async function setSecureToken(key: string, value: string): Promise<void> {
  if (Capacitor.isNativePlatform()) await SecureTokenPlugin.set({ key, value });
  else globalThis.localStorage.setItem(key, value);
}

async function removeSecureToken(key: string): Promise<void> {
  if (Capacitor.isNativePlatform()) await SecureTokenPlugin.remove({ key });
  else globalThis.localStorage?.removeItem(key);
}

async function persistRegistry(registry: DeviceRegistry): Promise<void> {
  await Preferences.set({ key: DEVICES_KEY, value: JSON.stringify({ version: 1, ...registry }) });
}

function parseRegistry(value: string): DeviceRegistry {
  const parsed = JSON.parse(value) as { version?: unknown; profiles?: unknown; activeProfileId?: unknown };
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.profiles)
    || (parsed.activeProfileId !== null && typeof parsed.activeProfileId !== 'string')) throw new Error('已保存的设备列表损坏，请恢复应用配置后重试');
  const ids = new Set<string>();
  const profiles = parsed.profiles.map((value: unknown) => {
    if (!value || typeof value !== 'object') throw new Error('已保存的设备信息损坏');
    const p = value as DeviceProfile;
    if (typeof p.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(p.id) || ids.has(p.id)
      || typeof p.nickname !== 'string' || !p.nickname.trim() || typeof p.serverUrl !== 'string'
      || (p.credentialId !== undefined && (typeof p.credentialId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(p.credentialId)))) throw new Error('已保存的设备信息损坏');
    ids.add(p.id);
    return { id: p.id, nickname: p.nickname, serverUrl: p.serverUrl, ...(p.credentialId ? { credentialId: p.credentialId } : {}) };
  });
  if (parsed.activeProfileId !== null && !ids.has(parsed.activeProfileId)) throw new Error('当前设备不在已保存列表中');
  return { profiles, activeProfileId: parsed.activeProfileId };
}

async function readRegistry(): Promise<DeviceRegistry> {
  const { value } = await Preferences.get({ key: DEVICES_KEY });
  if (value !== null) return parseRegistry(value);
  const { value: serverUrl } = await Preferences.get({ key: SERVER_URL_KEY });
  const pairingToken = await getSecureToken(PAIRING_TOKEN_KEY);
  const registry: DeviceRegistry = { profiles: [], activeProfileId: null };
  if (serverUrl && pairingToken) {
    const normalized = normalizeServerUrl(serverUrl);
    const profile = { id: crypto.randomUUID(), nickname: new URL(normalized).hostname, serverUrl: normalized };
    await setSecureToken(deviceTokenKey(profile.id), pairingToken);
    registry.profiles.push(profile);
    registry.activeProfileId = profile.id;
    try { await persistRegistry(registry); }
    catch (error) { await removeSecureToken(deviceTokenKey(profile.id)).catch(() => undefined); throw error; }
  } else {
    await persistRegistry(registry);
  }
  // Legacy keys remain the native background service's active-connection alias.
  return registry;
}

async function clearActiveAlias(): Promise<void> {
  await removeSecureToken(PAIRING_TOKEN_KEY);
  await Preferences.remove({ key: SERVER_URL_KEY });
}

async function readActiveAlias(): Promise<RemoteConfig | null> {
  const [{ value: serverUrl }, pairingToken] = await Promise.all([
    Preferences.get({ key: SERVER_URL_KEY }), getSecureToken(PAIRING_TOKEN_KEY),
  ]);
  return serverUrl && pairingToken ? { serverUrl, pairingToken } : null;
}

async function writeActiveAlias(config: RemoteConfig | null): Promise<void> {
  if (!config) { await clearActiveAlias(); return; }
  await setSecureToken(PAIRING_TOKEN_KEY, config.pairingToken);
  await Preferences.set({ key: SERVER_URL_KEY, value: config.serverUrl });
}

async function rollback(error: unknown, operations: (() => Promise<void>)[]): Promise<never> {
  const results = await Promise.allSettled(operations.map((operation) => operation()));
  if (results.some((result) => result.status === 'rejected')) throw new Error('设备配置操作失败，恢复原配置时也遇到错误；请重新选择并检查设备连接信息', { cause: error });
  throw error;
}

export function loadDeviceRegistry(): Promise<DeviceRegistry> { return serialize(readRegistry); }

export function loadDeviceConfig(id: string): Promise<RemoteDeviceConfig | null> {
  return serialize(async () => {
    const profile = (await readRegistry()).profiles.find((profile) => profile.id === id);
    return profile ? { ...profile, pairingToken: await getSecureToken(deviceTokenKey(id, profile.credentialId)) } : null;
  });
}

export function saveDeviceProfile(draft: DeviceProfileDraft): Promise<DeviceProfile> {
  return serialize(async () => {
    const serverUrl = normalizeServerUrl(draft.serverUrl);
    toWebSocketUrl(serverUrl);
    const pairingToken = draft.pairingToken.trim();
    if (!pairingToken) throw new Error('请输入配对令牌');
    const registry = await readRegistry();
    const previous = draft.id ? registry.profiles.find((profile) => profile.id === draft.id) : undefined;
    if (draft.id && !previous) throw new Error('此设备已被删除，请重新添加');
    const oldKey = previous ? deviceTokenKey(previous.id, previous.credentialId) : null;
    const oldToken = oldKey ? await getSecureToken(oldKey) : '';
    const tokenChanged = !previous || oldToken !== pairingToken;
    const credentialId = tokenChanged ? crypto.randomUUID() : previous?.credentialId;
    const profile: DeviceProfile = {
      id: previous?.id ?? crypto.randomUUID(),
      nickname: draft.nickname?.trim().slice(0, 80) || previous?.nickname || new URL(serverUrl).hostname,
      serverUrl,
      ...(credentialId ? { credentialId } : {}),
    };
    const key = deviceTokenKey(profile.id, profile.credentialId);
    const next = { ...registry, profiles: previous ? registry.profiles.map((p) => p.id === profile.id ? profile : p) : [...registry.profiles, profile] };
    try {
      // Publish an immutable credential revision together with its URL in one metadata write.
      // A crash before publication leaves the previous URL/token pair fully readable.
      if (tokenChanged) await setSecureToken(key, pairingToken);
      await persistRegistry(next);
    }
    catch (error) {
      if (tokenChanged) await removeSecureToken(key).catch(() => undefined);
      throw error;
    }
    if (tokenChanged && oldKey && oldKey !== key) await removeSecureToken(oldKey).catch(() => undefined);
    return profile;
  });
}

/** Caller must stop/drain the old runtime before changing the native active alias. */
export function activateDeviceProfile(id: string): Promise<RemoteDeviceConfig> {
  return serialize(async () => {
    const registry = await readRegistry();
    const profile = registry.profiles.find((profile) => profile.id === id);
    if (!profile) throw new Error('设备不存在');
    const pairingToken = await getSecureToken(deviceTokenKey(id, profile.credentialId));
    if (!pairingToken) throw new Error('此设备缺少配对令牌，请编辑设备');
    const previousAlias = await readActiveAlias();
    await persistRegistry({ ...registry, activeProfileId: id });
    try {
      await writeActiveAlias({ serverUrl: profile.serverUrl, pairingToken });
    } catch (error) {
      return rollback(error, [() => writeActiveAlias(previousAlias), () => persistRegistry(registry)]);
    }
    return { ...profile, pairingToken };
  });
}

export function deleteDeviceProfile(id: string): Promise<DeviceRegistry> {
  return serialize(async () => {
    const registry = await readRegistry();
    const profile = registry.profiles.find((profile) => profile.id === id);
    if (!profile) return registry;
    const key = deviceTokenKey(id, profile.credentialId);
    const token = await getSecureToken(key);
    const previousAlias = registry.activeProfileId === id ? await readActiveAlias() : null;
    const next = { profiles: registry.profiles.filter((profile) => profile.id !== id), activeProfileId: registry.activeProfileId === id ? null : registry.activeProfileId };
    await persistRegistry(next);
    try {
      if (registry.activeProfileId === id) await clearActiveAlias();
      await removeSecureToken(key);
    } catch (error) {
      return rollback(error, [
        () => persistRegistry(registry),
        () => token ? setSecureToken(key, token) : Promise.resolve(),
        ...(registry.activeProfileId === id ? [() => writeActiveAlias(previousAlias)] : []),
      ]);
    }
    return next;
  });
}

// Compatibility for existing preview callers; the registry is authoritative.
export async function loadRemoteConfig(): Promise<RemoteConfig | null> {
  const registry = await loadDeviceRegistry();
  if (!registry.activeProfileId) return null;
  const config = await loadDeviceConfig(registry.activeProfileId);
  return config?.pairingToken ? { serverUrl: config.serverUrl, pairingToken: config.pairingToken } : null;
}

export async function saveRemoteConfig(config: RemoteConfig): Promise<RemoteConfig> {
  const registry = await loadDeviceRegistry();
  const profile = await saveDeviceProfile({ ...config, id: registry.activeProfileId ?? undefined });
  const saved = await activateDeviceProfile(profile.id);
  return { serverUrl: saved.serverUrl, pairingToken: saved.pairingToken };
}

export async function clearRemoteConfig(): Promise<void> {
  const registry = await loadDeviceRegistry();
  if (registry.activeProfileId) await deleteDeviceProfile(registry.activeProfileId);
}

export function storageDescription(): string {
  return Capacitor.isNativePlatform()
    ? '设备昵称和地址保存在 Preferences；每台设备的令牌由 Android Keystore AES-GCM 分别加密保存。'
    : '浏览器预览模式不具备系统级安全存储，仅用于界面调试。';
}
