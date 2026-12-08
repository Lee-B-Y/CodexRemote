import { afterEach, describe, expect, it, vi } from 'vitest';
import { capturePendingActionBeforeStop, DeviceActionInbox, DeviceRuntimeQueue, deviceRuntimeKey, deviceRuntimeScope, acceptsDeviceAction } from '../src/lib/deviceRuntime';
import { cacheScope, loadRemoteCache, saveRemoteCache, type RemoteCacheSnapshot } from '../src/lib/remoteCache';

afterEach(() => vi.unstubAllGlobals());

describe('device runtime isolation', () => {
  const device = { id: 'office', nickname: 'Office', serverUrl: 'https://bridge.example', pairingToken: 'office-token' };
  it('preserves a renamed device identity and replaces the runtime for a different device or token', () => {
    expect(deviceRuntimeKey({ ...device, nickname: '工作电脑' })).toBe(deviceRuntimeKey(device));
    expect(deviceRuntimeKey({ ...device, id: 'laptop' })).not.toBe(deviceRuntimeKey(device));
    expect(deviceRuntimeKey({ ...device, pairingToken: 'laptop-token' })).not.toBe(deviceRuntimeKey(device));
    expect(deviceRuntimeScope(device)).toBe(cacheScope(device.serverUrl, device.pairingToken));
  });

  it('drains an old pending start, skips stale resume work, stops and only then starts the selected host', async () => {
    const queue = new DeviceRuntimeQueue();
    const oldEpoch = queue.epoch;
    const calls: string[] = [];
    let release!: () => void;
    const oldStart = queue.run(oldEpoch, async () => {
      calls.push('old:start');
      await new Promise<void>((resolve) => { release = resolve; });
      calls.push('old:ready');
    });
    await Promise.resolve();
    const oldResume = queue.run(oldEpoch, async () => { calls.push('old:resume'); });
    const stopped = queue.invalidate(async () => { calls.push('stop'); });
    const newStart = queue.run(queue.epoch, async () => { calls.push('new:start'); });
    expect(calls).toEqual(['old:start']);
    release();
    await Promise.all([oldStart, oldResume, stopped, newStart]);
    expect(calls).toEqual(['old:start', 'old:ready', 'stop', 'new:start']);
  });

  it('rejects legacy, old-device and unknown-thread notification actions', () => {
    const scope = deviceRuntimeScope(device);
    expect(acceptsDeviceAction({ threadId: 'work', deviceScope: scope }, scope, ['work'])).toBe(true);
    expect(acceptsDeviceAction({ threadId: 'work' }, scope, ['work'])).toBe(false);
    expect(acceptsDeviceAction({ threadId: 'work', deviceScope: 'old-device' }, scope, ['work'])).toBe(false);
    expect(acceptsDeviceAction({ threadId: 'other', deviceScope: scope }, scope, ['work'])).toBe(false);
  });

  it('buffers current-device notification taps until its threads hydrate and consumes each nonce once', () => {
    const scope = deviceRuntimeScope(device);
    const inbox = new DeviceActionInbox(scope);
    const action = { threadId: 'work', deviceScope: scope, nonce: 'tap-once' };
    inbox.receive(action); inbox.receive(action);
    inbox.receive({ threadId: 'foreign', deviceScope: 'other-device', nonce: 'foreign-tap' });
    expect(inbox.drain([])).toEqual([]);
    expect(inbox.drain(['work', 'foreign'])).toEqual(['work']);
    inbox.receive(action);
    expect(inbox.drain(['work'])).toEqual([]);
  });

  it('captures a cold-start notification before native stop clears it and delivers it after hydration', async () => {
    const scope = deviceRuntimeScope(device);
    const tap = { threadId: 'work', deviceScope: scope, nonce: 'cold-start' };
    let nativePending: typeof tap | null = tap;
    const calls: string[] = [];
    const captured = await capturePendingActionBeforeStop(
      async () => { calls.push('consume'); const action = nativePending; nativePending = null; return action; },
      async () => { calls.push('stop'); nativePending = null; },
    );
    expect(calls).toEqual(['consume', 'stop']);
    expect(captured).toEqual(tap);
    const inbox = new DeviceActionInbox(scope);
    inbox.receive(captured!);
    expect(inbox.drain([])).toEqual([]);
    expect(inbox.drain(['work'])).toEqual(['work']);
    const otherDevice = new DeviceActionInbox('other-device');
    otherDevice.receive(captured!);
    expect(otherDevice.drain(['work'])).toEqual([]);
  });

  it('keeps messages from two devices isolated even when they share a URL and thread id', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('indexedDB', undefined);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    });
    const snapshot = (content: string): RemoteCacheSnapshot => ({
      schema: 4, savedAt: Date.now(), syncCursor: 1, threadIndexVersion: 1, selectedThreadId: 'shared-thread',
      threads: [{ id: 'shared-thread', title: content, preview: '', cwd: 'D:/work', modelProvider: '', updatedAt: Date.now(), state: 'idle', unread: 0, parentThreadId: null, agentNickname: null, agentRole: null, source: null }],
      messagesByThread: { 'shared-thread': [{ id: 'reply', threadId: 'shared-thread', role: 'assistant', content, createdAt: Date.now(), status: 'complete' }] }, historyByThread: {},
    });
    const a = deviceRuntimeScope(device);
    const b = deviceRuntimeScope({ ...device, pairingToken: 'laptop-token' });
    await saveRemoteCache(a, snapshot('Office reply'));
    await saveRemoteCache(b, snapshot('Laptop reply'));
    expect((await loadRemoteCache(a))?.messagesByThread['shared-thread']?.[0]?.content).toBe('Office reply');
    expect((await loadRemoteCache(b))?.messagesByThread['shared-thread']?.[0]?.content).toBe('Laptop reply');
  });
});
