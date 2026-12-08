import { Capacitor, registerPlugin } from '@capacitor/core';
import { parseUpdateManifest, type AndroidUpdateManifest } from './appUpdateManifest';

export interface InstalledAppVersion {
  packageName: string;
  versionCode: number;
  versionName: string;
}

interface AppUpdatesPluginApi {
  getVersion(): Promise<InstalledAppVersion>;
  checkForUpdate(): Promise<{ manifest: unknown }>;
  downloadAndInstall(options: { manifest: AndroidUpdateManifest }): Promise<{ status: 'permissionRequired' | 'installerOpened' }>;
}

const AppUpdates = registerPlugin<AppUpdatesPluginApi>('AppUpdates');

export function supportsAppUpdates(): boolean {
  return Capacitor.getPlatform() === 'android';
}

export async function getInstalledAppVersion(): Promise<InstalledAppVersion> {
  return AppUpdates.getVersion();
}

/** Static cloud endpoint; never depends on pairing, WSS, Bridge, CLI or Desktop. */
export async function checkForAppUpdate(): Promise<AndroidUpdateManifest> {
  const result = await AppUpdates.checkForUpdate();
  return parseUpdateManifest(result.manifest);
}

export async function installAppUpdate(manifest: AndroidUpdateManifest) {
  return AppUpdates.downloadAndInstall({ manifest: parseUpdateManifest(manifest) });
}
