import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { RemoteConfig } from './configStore';
import { cacheScope } from './remoteCache';

export interface BackgroundAction {
  threadId?: string;
  action?: string;
  kind?: 'approval' | 'completion' | 'background';
  nonce?: string;
  deviceScope?: string;
}

interface CodexBackgroundPluginApi {
  requestNotificationPermission(): Promise<{ granted: boolean }>;
  getStatus(): Promise<{ running: boolean; notificationsGranted: boolean; sdkInt: number; deviceScope?: string }>;
  start(options: { title?: string; text?: string; threadId?: string; action?: string; serverUrl?: string; deviceScope?: string }): Promise<{ running: boolean }>;
  update(options: { title?: string; text?: string; threadId?: string; action?: string; deviceScope?: string }): Promise<{ running: boolean }>;
  stop(): Promise<{ running: boolean }>;
  notifyApproval(options: { threadId: string; title?: string; text?: string; action?: string; alertKind?: 'approval' | 'input'; notificationId?: number; deviceScope?: string }): Promise<void>;
  notifyCompletion(options: { threadId: string; title?: string; text?: string; action?: string; notificationId?: number; deviceScope?: string }): Promise<void>;
  cancelNotification(options: { notificationId?: number; kind?: string; threadId?: string; deviceScope?: string }): Promise<void>;
  consumePendingAction(): Promise<{ action: BackgroundAction | null }>;
  addListener(eventName: 'notificationAction', listener: (event: BackgroundAction) => void): Promise<PluginListenerHandle>;
}

export const CodexBackground = registerPlugin<CodexBackgroundPluginApi>('CodexBackground');

export async function startBackgroundRuntime(config: RemoteConfig, threadId?: string, deviceScope=cacheScope(config.serverUrl,config.pairingToken)): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const permission = await CodexBackground.requestNotificationPermission();
    if (!permission.granted) return false;
    await CodexBackground.start({
      title: 'Codex Mobile Remote',
      text: `后台连接已启用 · ${new URL(config.serverUrl).host}`,
      threadId: threadId ?? '',
      action: threadId ? 'openThread' : 'openBackground',
      serverUrl: config.serverUrl,
      deviceScope,
    });
    return true;
  } catch {
    return false;
  }
}

export async function resumeBackgroundRuntime(config: RemoteConfig, threadId?: string, deviceScope=cacheScope(config.serverUrl,config.pairingToken)): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const status = await CodexBackground.getStatus();
    if (status.running && status.deviceScope===deviceScope) return true;
  } catch {
    // Fall through to a full permission check and start attempt.
  }
  return startBackgroundRuntime(config, threadId, deviceScope);
}

export async function updateBackgroundThread(threadId?: string, title?: string, deviceScope?: string): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const status = await CodexBackground.getStatus();
    if (!status.running || !deviceScope || status.deviceScope!==deviceScope) return false;
    const result = await CodexBackground.update({
      title: 'Codex Mobile Remote',
      text: title ? `后台同步 · ${title}` : '后台连接与审批提醒已启用',
      threadId: threadId ?? '',
      action: threadId ? 'openThread' : 'openBackground',
      deviceScope,
    });
    return result.running;
  } catch {
    return false;
  }
}
