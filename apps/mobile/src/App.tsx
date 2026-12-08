import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ConversationScreen } from './components/ConversationScreen';
import { NewThreadSheet } from './components/NewThreadSheet';
import { SetupScreen } from './components/SetupScreen';
import { ThreadList } from './components/ThreadList';
import { useRemote } from './hooks/useRemote';
import { activateDeviceProfile, deleteDeviceProfile, loadDeviceConfig, loadDeviceRegistry, normalizeServerUrl, saveDeviceProfile, type DeviceProfile, type DeviceProfileDraft, type DeviceRegistry, type RemoteDeviceConfig } from './lib/configStore';
import { DeviceManager } from './components/DeviceManager';
import { capturePendingActionBeforeStop, DeviceActionInbox, DeviceOperationGate, DeviceRuntimeQueue, deviceRuntimeKey, deviceRuntimeScope } from './lib/deviceRuntime';
import { initializeNotifications } from './lib/notifications';
import { CodexBackground, resumeBackgroundRuntime, startBackgroundRuntime, updateBackgroundThread, type BackgroundAction } from './lib/background';
import { draftScope, flushDrafts, pruneStoredDrafts } from './lib/draftStore';

/** App-wide storage work stays alive when the selected thread or device unmounts. */
export class AppDraftLifecycle {
  constructor(private storage: { flush: () => Promise<void>; prune: () => Promise<void> }, private onError: (message: string) => void) {}

  async beforeLeaving<T>(operation: () => T | Promise<T>): Promise<T> {
    try { await this.storage.flush(); }
    catch (reason) {
      this.onError(`草稿保存失败：${reason instanceof Error ? reason.message : '本地存储不可用'}`);
      throw reason;
    }
    return operation();
  }

  async flush(): Promise<boolean> {
    try { await this.beforeLeaving(() => undefined); return true; }
    catch { return false; }
  }

  async activity(isActive: boolean): Promise<boolean> {
    if (!isActive) return this.flush();
    try { await this.storage.prune(); return true; }
    catch (reason) {
      this.onError(`草稿清理失败：${reason instanceof Error ? reason.message : '本地存储不可用'}`);
      return false;
    }
  }
}

export function popThreadBackStack(stack: string[]): { previousThreadId: string | null; remaining: string[] } {
  if (stack.length === 0) return { previousThreadId: null, remaining: [] };
  return { previousThreadId: stack.at(-1) ?? null, remaining: stack.slice(0, -1) };
}

export function App() {
  const [registry, setRegistry] = useState<DeviceRegistry | null>(null);
  const [device, setDevice] = useState<RemoteDeviceConfig | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [editing, setEditing] = useState<RemoteDeviceConfig | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [draftError, setDraftError] = useState('');
  const drafts = useMemo(() => new AppDraftLifecycle({ flush: flushDrafts, prune: pruneStoredDrafts }, setDraftError), []);
  const queue = useRef(new DeviceRuntimeQueue()).current;
  const changingRef = useRef(new DeviceOperationGate());
  const fullRefreshRef = useRef<(() => Promise<void>) | null>(null);
  const bootstrapActionRef = useRef<BackgroundAction | null>(null);
  const setFullRefresh = useCallback((operation: (() => Promise<void>) | null) => { fullRefreshRef.current = operation; }, []);

  useEffect(() => {
    let appActive = true;
    let disposed = false;
    let listener: { remove: () => Promise<void> } | null = null;
    const onVisibility = () => { void drafts.activity(appActive && document.visibilityState !== 'hidden'); };
    const onLeaving = () => { void drafts.flush(); };
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onLeaving);
    window.addEventListener('beforeunload', onLeaving);
    const timer = window.setInterval(() => {
      if (appActive && document.visibilityState !== 'hidden') void drafts.activity(true);
    }, 60 * 60_000);
    if (Capacitor.isNativePlatform()) void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      appActive = isActive;
      onVisibility();
    }).then((handle) => { if (disposed) void handle.remove(); else listener = handle; })
      .catch((reason) => { if (!disposed) setDraftError(reason instanceof Error ? reason.message : '无法监听草稿保存状态'); });
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onLeaving);
      window.removeEventListener('beforeunload', onLeaving);
      void listener?.remove();
      void drafts.flush();
    };
  }, [drafts]);

  useEffect(() => {
    let cancelled = false;
    void initializeNotifications();
    if (Capacitor.isNativePlatform()) void SystemBars.setStyle({ style: SystemBarsStyle.Light });
    void (async () => {
      await queue.invalidate(async () => {
        if (!Capacitor.isNativePlatform()) return;
        const action = await capturePendingActionBeforeStop(
          async () => (await CodexBackground.consumePendingAction()).action,
          () => CodexBackground.stop(),
        );
        // Keep a capture from the first StrictMode effect if the second finds no pending action.
        if (action) bootstrapActionRef.current = action;
      });
      if (cancelled) return;
      const saved = await loadDeviceRegistry();
      const selected = saved.activeProfileId ? await activateDeviceProfile(saved.activeProfileId) : null;
      if (cancelled) return;
      setRegistry(saved); setDevice(selected);
    })().catch((reason) => {
      if (cancelled) return;
      setError(reason instanceof Error ? reason.message : '设备配置读取失败');
      void loadDeviceRegistry().then(setRegistry).catch(() => setRegistry({ profiles: [], activeProfileId: null }));
    });
    return () => { cancelled = true; };
  }, [queue]);

  useEffect(() => {
    if (device || !Capacitor.isNativePlatform()) return;
    let disposed = false;
    let listener: { remove: () => Promise<void> } | null = null;
    void CapacitorApp.addListener('backButton', () => {
      if (disposed || changingRef.current.busy) return;
      if (editing !== undefined) { void drafts.flush(); setEditing(undefined); }
      else void drafts.beforeLeaving(() => CapacitorApp.exitApp()).catch(() => undefined);
    }).then((handle) => { if (disposed) void handle.remove(); else listener = handle; });
    return () => { disposed = true; void listener?.remove(); };
  }, [device, editing, busy, drafts]);

  async function withDeviceOperation<T>(operation: () => Promise<T>): Promise<T> {
    return changingRef.current.run(async () => {
      setBusy(true); setError('');
      try { return await operation(); }
      catch (reason) { setError(reason instanceof Error ? reason.message : '设备操作失败'); throw reason; }
      finally { setBusy(false); }
    });
  }

  async function transition(operation: () => Promise<RemoteDeviceConfig | null>) {
    return drafts.beforeLeaving(async () => {
      bootstrapActionRef.current = null;
      const stopped = queue.invalidate(async () => { if (Capacitor.isNativePlatform()) await CodexBackground.stop(); });
      // Destroy the hook and all navigation/listener state before changing the selected credentials.
      flushSync(() => { setDevice(null); setShowSettings(true); });
      try {
        await stopped;
        if (Capacitor.isNativePlatform()) await CodexBackground.consumePendingAction();
        const selected = await operation();
        setRegistry(await loadDeviceRegistry());
        setDevice(selected); setEditing(undefined); setShowSettings(selected === null);
      } catch (reason) {
        setRegistry(await loadDeviceRegistry().catch(() => ({ profiles: [], activeProfileId: null })));
        setError(reason instanceof Error ? reason.message : '设备切换失败');
        throw reason;
      }
    });
  }

  async function selectDevice(id: string) {
    await withDeviceOperation(async () => {
      if (id === device?.id) { setEditing(undefined); setShowSettings(false); return; }
      await transition(() => activateDeviceProfile(id));
    });
  }

  async function saveDevice(draft: DeviceProfileDraft) {
    await withDeviceOperation(async () => {
      const sameConnection = device && draft.id === device.id && normalizeServerUrl(draft.serverUrl) === device.serverUrl
        && draft.pairingToken.trim() === device.pairingToken;
      if (sameConnection && device) {
        const profile = await saveDeviceProfile(draft);
        setRegistry(await loadDeviceRegistry());
        setDevice({ ...profile, pairingToken: device.pairingToken });
        setEditing(undefined); setShowSettings(false);
        return;
      }
      await transition(async () => activateDeviceProfile((await saveDeviceProfile(draft)).id));
    });
  }

  async function removeDevice(id: string) {
    await withDeviceOperation(async () => {
      if (id === device?.id) { await transition(async () => { await deleteDeviceProfile(id); return null; }); return; }
      setRegistry(await deleteDeviceProfile(id));
      if (editing?.id === id) setEditing(undefined);
    });
  }

  function editDevice(id: string) {
    void withDeviceOperation(async () => {
      const saved = await loadDeviceConfig(id);
      if (!saved) throw new Error('此设备已被删除');
      setEditing(saved); setShowSettings(true);
    }).catch((reason) => setError(reason instanceof Error ? reason.message : '设备读取失败'));
  }

  if (!registry) return <main className="loading-screen"><div className="brand-mark"><span /></div><p>正在读取安全配置…</p></main>;
  const settingsVisible = showSettings || device === null;
  return (
    <>
      {device && <ConnectedDeviceApp key={deviceRuntimeKey(device)} device={device} profiles={registry.profiles} queue={queue} initialAction={bootstrapActionRef.current}
        drafts={drafts} deviceOperationBusy={busy} settingsVisible={settingsVisible} onManage={() => { if (changingRef.current.busy) return; void drafts.flush(); setEditing(undefined); setShowSettings(true); }}
        onCloseSettings={() => { if (changingRef.current.busy) return; if (editing !== undefined) setEditing(undefined); else setShowSettings(false); }}
        onSelectDevice={(id) => { void selectDevice(id).catch(() => undefined); }} setFullRefresh={setFullRefresh} />}
      {settingsVisible && (editing !== undefined ? (
        <SetupScreen key={editing?.id ?? 'new-device'} initialDevice={editing} onSaved={() => undefined} onSaveDevice={saveDevice}
          onCancel={busy ? undefined : () => { if (!changingRef.current.busy) setEditing(undefined); }}
          onFullRefresh={device && editing?.id === device.id ? async () => withDeviceOperation(async () => { void drafts.flush(); await fullRefreshRef.current?.(); setEditing(undefined); setShowSettings(false); }) : undefined} />
      ) : (
        <DeviceManager profiles={registry.profiles} activeProfileId={device?.id ?? null} busy={busy} error={error}
          onSelect={selectDevice} onEdit={editDevice} onDelete={removeDevice} onAdd={() => { if (!changingRef.current.busy) setEditing(null); }}
          onBack={device ? () => { if (!changingRef.current.busy) setShowSettings(false); } : undefined} />
      ))}
      {draftError && <div className="error-toast" role="alert">
        <span>{draftError}</span>
        <button type="button" onClick={() => setDraftError('')} aria-label="关闭草稿错误提示">×</button>
      </div>}
    </>
  );
}

interface ConnectedDeviceProps {
  device: RemoteDeviceConfig;
  profiles: DeviceProfile[];
  queue: DeviceRuntimeQueue;
  settingsVisible: boolean;
  onManage: () => void;
  onCloseSettings: () => void;
  onSelectDevice: (id: string) => void;
  setFullRefresh: (operation: (() => Promise<void>) | null) => void;
  initialAction: BackgroundAction | null;
  drafts: AppDraftLifecycle;
  deviceOperationBusy: boolean;
}

function ConnectedDeviceApp({ device, profiles, queue, settingsVisible: showSettings, onManage, onCloseSettings, onSelectDevice, setFullRefresh, initialAction, drafts, deviceOperationBusy }: ConnectedDeviceProps) {
  const config = useMemo(() => ({ serverUrl: device.serverUrl, pairingToken: device.pairingToken }), [device.serverUrl, device.pairingToken]);
  const epoch = useRef(queue.epoch).current;
  const scope = deviceRuntimeScope(config);
  const deviceDraftScope = useMemo(() => draftScope(device), [device.id, device.credentialId, device.serverUrl]);
  const actionInbox = useRef(new DeviceActionInbox(scope)).current;
  const [showNewThread, setShowNewThread] = useState(false);
  const [backgroundError, setBackgroundError] = useState('');
  const [selectedAgentByThread, setSelectedAgentByThread] = useState<Record<string, string | null>>({});
  const threadBackStackRef = useRef<string[]>([]);
  const remote = useRemote(config,!showSettings&&!showNewThread,false,deviceDraftScope);
  const currentThreadsRef = useRef(remote.threads);
  currentThreadsRef.current = remote.threads;

  // Includes selection changes initiated by host events or a newly created side chat.
  useEffect(() => () => { void drafts.flush(); }, [drafts, remote.selectedThreadId]);

  useEffect(() => { setFullRefresh(remote.fullRefresh); return () => setFullRefresh(null); }, [remote.fullRefresh, setFullRefresh]);

  const openRootThread = useCallback((threadId: string) => {
    if (deviceOperationBusy) return;
    void drafts.flush();
    threadBackStackRef.current = [];
    setSelectedAgentByThread((current) => ({ ...current, [threadId]: null }));
    remote.selectThread(threadId);
  }, [deviceOperationBusy, drafts, remote.selectThread]);

  const openNestedThread = useCallback((threadId: string) => {
    if (deviceOperationBusy) return;
    void drafts.flush();
    const currentThreadId = remote.selectedThreadId;
    if (currentThreadId && currentThreadId !== threadId) threadBackStackRef.current.push(currentThreadId);
    setSelectedAgentByThread((current) => ({ ...current, [threadId]: null }));
    remote.selectThread(threadId);
  }, [deviceOperationBusy, drafts, remote.selectThread, remote.selectedThreadId]);

  const deliverPendingActions = useCallback(() => {
    if (deviceOperationBusy || !queue.isCurrent(epoch)) return;
    for (const threadId of actionInbox.drain(currentThreadsRef.current.map((thread) => thread.id))) openRootThread(threadId);
  }, [actionInbox, deviceOperationBusy, queue, epoch, openRootThread]);

  useEffect(() => { deliverPendingActions(); }, [remote.threads, deliverPendingActions]);
  useEffect(() => {
    if (initialAction) { actionInbox.receive(initialAction); deliverPendingActions(); }
  }, [initialAction, actionInbox, deliverPendingActions]);

  const navigateBack = useCallback(() => {
    if (deviceOperationBusy) return;
    void drafts.flush();
    const currentThreadId = remote.selectedThreadId;
    if (currentThreadId && selectedAgentByThread[currentThreadId]) {
      setSelectedAgentByThread((current) => ({ ...current, [currentThreadId]: null }));
      return;
    }
    const { previousThreadId, remaining } = popThreadBackStack(threadBackStackRef.current);
    threadBackStackRef.current = remaining;
    if (previousThreadId) {
      remote.selectThread(previousThreadId);
      return;
    }
    remote.selectThread(null);
  }, [deviceOperationBusy, drafts, remote.selectThread, remote.selectedThreadId, selectedAgentByThread]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    void queue.run(epoch, () => startBackgroundRuntime(config, undefined, scope)).then((running) => {
      if (!queue.isCurrent(epoch) || running === undefined) return;
      setBackgroundError(running ? '' : 'Android 后台通知服务未启动；请检查通知权限后重新回到 App。');
    });
  }, [config, epoch, queue, scope]);

  useEffect(() => {
    if (!config || !Capacitor.isNativePlatform()) return;
    let listener: { remove: () => Promise<void> } | null = null;
    let disposed = false;
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) return;
      void queue.run(epoch, () => resumeBackgroundRuntime(config, remote.selectedThreadId ?? undefined, scope)).then((running) => {
        if (disposed || !queue.isCurrent(epoch) || running === undefined) return;
        setBackgroundError(running ? '' : 'Android 后台通知服务仍未启动；请确认通知权限和系统后台运行限制。');
      });
    }).then((handle) => { if (disposed) void handle.remove(); else listener = handle; });
    return () => { disposed = true; void listener?.remove(); };
  }, [config, remote.selectedThreadId, epoch, queue, scope]);

  useEffect(() => {
    if (!config || !Capacitor.isNativePlatform()) return;
    void queue.run(epoch, () => updateBackgroundThread(remote.selectedThreadId ?? undefined, remote.selectedThread?.title, scope));
  }, [config, remote.selectedThread?.title, remote.selectedThreadId, epoch, queue, scope]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let listener: { remove: () => Promise<void> } | null = null;
    let disposed = false;
    const openAction = (action: { threadId?: string; nonce?: string; deviceScope?: string }) => {
      if (disposed || !queue.isCurrent(epoch)) return;
      actionInbox.receive(action);
      deliverPendingActions();
    };
    void CodexBackground.addListener('notificationAction', openAction).then((handle) => { if (disposed) void handle.remove(); else listener = handle; });
    void CodexBackground.consumePendingAction().then(({ action }) => { if (action) openAction(action); }).catch(() => undefined);
    return () => { disposed = true; void listener?.remove(); };
  }, [actionInbox, deliverPendingActions, epoch, queue]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let listener: { remove: () => Promise<void> } | null = null;
    let disposed = false;
    void CapacitorApp.addListener('backButton', () => {
      if (disposed || deviceOperationBusy || !queue.isCurrent(epoch)) return;
      if (showNewThread) { void drafts.flush(); setShowNewThread(false); }
      else if (showSettings) { void drafts.flush(); onCloseSettings(); }
      else if (remote.selectedThreadId) navigateBack();
      else void drafts.beforeLeaving(() => CapacitorApp.exitApp()).catch(() => undefined);
    }).then((handle) => {
      if (disposed) void handle.remove(); else listener = handle;
    });
    return () => { disposed = true; void listener?.remove(); };
  }, [deviceOperationBusy, drafts, navigateBack, remote.selectedThreadId, showNewThread, showSettings, onCloseSettings, epoch, queue]);


  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let listener: { remove: () => Promise<void> } | null = null;
    let disposed = false;
    void LocalNotifications.addListener('localNotificationActionPerformed', ({ notification }) => {
      const extra = notification.extra as { threadId?: unknown; deviceScope?: unknown } | undefined;
      if (!disposed && queue.isCurrent(epoch) && extra) { actionInbox.receive(extra); deliverPendingActions(); }
    }).then((handle) => {
      if (disposed) void handle.remove(); else listener = handle;
    });
    return () => { disposed = true; void listener?.remove(); };
  }, [actionInbox, deliverPendingActions, epoch, queue]);

  if (showSettings) return null;

  return (
    <>
      {remote.selectedThread ? (
        <ConversationScreen
          key={remote.selectedThread.id}
          thread={remote.selectedThread}
          allThreads={remote.threads}
          draftScope={deviceDraftScope}
          onCreateSideChat={remote.startSideChat}
          sideChatCreating={remote.sideChatCreating}
          messages={remote.selectedMessages}
          subagents={remote.selectedSubagents}
          approvals={remote.selectedApprovals}
          userInputs={remote.selectedUserInputs}
          userInputsReady={remote.userInputsReady}
          onAnswerUserInput={remote.answerUserInput}
          compaction={remote.selectedCompaction}
          promptQueue={remote.selectedPromptQueue}
          gitDiff={remote.selectedGitDiff}
          models={remote.models}
          skills={remote.skills}
          selectedModel={remote.selectedModel}
          selectedEffort={remote.selectedEffort}
          modelSettingsEditable={remote.modelSettingsEditable}
          modelSettingsPending={remote.modelSettingsPending}
          selectedPermissionMode={remote.selectedPermissionMode}
          permissionModeStatus={remote.permissionModeStatus}
          phase={remote.phase}
          phaseDetail={remote.phaseDetail}
          running={remote.running}
          canInterrupt={remote.canInterrupt}
          currentTurnId={remote.selectedTurnId}
          historyHasMore={Boolean(remote.selectedHistory?.hasMore)}
          historyLoading={remote.historyLoading}
          selectedAgentId={selectedAgentByThread[remote.selectedThread.id] ?? null}
          onSelectAgent={(agentId) => setSelectedAgentByThread((current) => ({ ...current, [remote.selectedThread!.id]: agentId }))}
          onLoadOlderHistory={remote.loadOlderHistory}
          onBack={navigateBack}
          onReconnect={remote.reconnect}
          onSend={remote.sendMessage}
          onCancelQueuedPrompt={remote.cancelQueuedPrompt}
          onPromoteQueuedPrompt={remote.promoteQueuedPrompt}
          onResumePromptQueue={remote.resumePromptQueue}
          onRefreshGitDiff={remote.refreshGitDiff}
          onInterrupt={remote.interrupt}
          onSelectModel={remote.selectModel}
          onSelectEffort={remote.selectEffort}
          onSelectPermissionMode={remote.selectPermissionMode}
          onResolveApproval={remote.resolveApproval}
          onDismissCompaction={() => remote.dismissCompaction(remote.selectedThread!.id)}
          onOpenThread={openNestedThread}
          onLoadAttachment={remote.loadHostAttachment}
          onDownloadAttachment={remote.downloadHostAttachment}
        />
      ) : (
        <ThreadList
          threads={remote.threads}
          projects={remote.projects}
          phase={remote.phase}
          phaseDetail={remote.phaseDetail || (remote.phase === 'connected' && !remote.codexReady ? 'Bridge 已连接，但 Codex app-server 尚未就绪' : '')}
          onSelect={openRootThread}
          onCreate={() => setShowNewThread(true)}
          onSettings={onManage}
          onReconnect={remote.reconnect}
          deviceProfiles={profiles}
          activeProfileId={device.id}
          onSelectDevice={onSelectDevice}
        />
      )}

      {showNewThread && (
        <NewThreadSheet models={remote.models} onClose={() => setShowNewThread(false)} onStart={remote.startThread} />
      )}

      {(remote.lastError || backgroundError) && (
        <div className="error-toast" role="alert">
          <span>{remote.lastError || backgroundError}</span>
          <button type="button" onClick={() => { remote.dismissError(); setBackgroundError(''); }} aria-label="关闭错误提示">×</button>
        </div>
      )}
    </>
  );
}
