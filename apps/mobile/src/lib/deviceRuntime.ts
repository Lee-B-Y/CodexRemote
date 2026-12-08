import type { RemoteDeviceConfig } from './configStore';
import { cacheScope } from './remoteCache';

export function deviceRuntimeScope(config: Pick<RemoteDeviceConfig, 'serverUrl' | 'pairingToken'>): string {
  return cacheScope(config.serverUrl, config.pairingToken);
}

export function deviceRuntimeKey(config: RemoteDeviceConfig): string {
  return `${config.id}:${deviceRuntimeScope(config)}`;
}

export function acceptsDeviceAction(action: { threadId?: unknown; deviceScope?: unknown }, scope: string, threadIds: string[]): boolean {
  return action.deviceScope === scope && typeof action.threadId === 'string' && threadIds.includes(action.threadId);
}

export async function capturePendingActionBeforeStop<T>(consume: () => Promise<T | null>, stop: () => Promise<unknown>): Promise<T | null> {
  const action = await consume();
  await stop();
  return action;
}

/** Profile saves and device changes share one synchronous ownership boundary. */
export class DeviceOperationGate {
  private active = false;
  get busy(): boolean { return this.active; }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.active) throw new Error('设备操作正在进行，请稍候');
    this.active = true;
    try { return await operation(); }
    finally { this.active = false; }
  }
}

interface PendingDeviceAction { threadId: string; deviceScope: string; nonce?: string }

/** Notification intents can arrive before this device's cached/indexed threads do. */
export class DeviceActionInbox {
  private pending = new Map<string, PendingDeviceAction>();
  private consumedNonces = new Set<string>();
  constructor(private readonly scope: string) {}

  receive(action: { threadId?: unknown; deviceScope?: unknown; nonce?: unknown }): void {
    if (action.deviceScope !== this.scope || typeof action.threadId !== 'string' || !action.threadId || action.threadId === 'global') return;
    const nonce = typeof action.nonce === 'string' ? action.nonce : undefined;
    if (nonce && this.consumedNonces.has(nonce)) return;
    this.pending.set(nonce ?? `thread:${action.threadId}`, { threadId: action.threadId, deviceScope: this.scope, nonce });
    if (this.pending.size > 32) this.pending.delete(this.pending.keys().next().value!);
  }

  drain(threadIds: string[]): string[] {
    const ready = new Set<string>();
    for (const [key, action] of this.pending) {
      if (!acceptsDeviceAction(action, this.scope, threadIds)) continue;
      this.pending.delete(key);
      if (action.nonce) this.consumedNonces.add(action.nonce);
      ready.add(action.threadId);
    }
    return [...ready];
  }
}

/** Drain in-flight native work before stop; obsolete queued work cannot restart the old host. */
export class DeviceRuntimeQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private generation = 0;
  get epoch(): number { return this.generation; }
  isCurrent(epoch: number): boolean { return epoch === this.generation; }

  run<T>(epoch: number, operation: () => Promise<T>): Promise<T | undefined> {
    const next = this.tail.then(() => this.isCurrent(epoch) ? operation() : undefined);
    this.tail = next.catch(() => undefined);
    return next;
  }

  invalidate(stop: () => Promise<unknown>): Promise<unknown> {
    this.generation += 1;
    const next = this.tail.then(stop);
    this.tail = next.catch(() => undefined);
    return next;
  }
}
