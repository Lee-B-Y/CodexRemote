import { describe, expect, it } from 'vitest';
import { AppDraftLifecycle } from '../src/App';

describe('application draft lifecycle', () => {
  it('finishes all draft writes before stopping a device or unmounting its runtime', async () => {
    const events: string[] = [];
    let release!: () => void;
    const lifecycle = new AppDraftLifecycle({
      flush: async () => { events.push('save:start'); await new Promise<void>((resolve) => { release = resolve; }); events.push('save:done'); },
      prune: async () => {},
    }, () => {});
    const transition = lifecycle.beforeLeaving(async () => { events.push('stop'); events.push('unmount'); events.push('activate:new'); return 'new'; });
    expect(events).toEqual(['save:start']);
    release();
    await expect(transition).resolves.toBe('new');
    expect(events).toEqual(['save:start', 'save:done', 'stop', 'unmount', 'activate:new']);
  });

  it('preserves the active runtime and reports a visible error when a switch cannot save drafts', async () => {
    let selectedDevice = 'old';
    const errors: string[] = [];
    const lifecycle = new AppDraftLifecycle({ flush: async () => { throw new Error('quota exceeded'); }, prune: async () => {} }, (message) => errors.push(message));
    await expect(lifecycle.beforeLeaving(() => { selectedDevice = 'new'; })).rejects.toThrow('quota exceeded');
    expect(selectedDevice).toBe('old');
    expect(errors).toEqual(['草稿保存失败：quota exceeded']);
  });

  it('reports failures from best-effort navigation/background saves without an unhandled rejection', async () => {
    const errors: string[] = [];
    const lifecycle = new AppDraftLifecycle({ flush: async () => { throw new Error('write failed'); }, prune: async () => {} }, (message) => errors.push(message));
    await expect(lifecycle.flush()).resolves.toBe(false);
    expect(errors).toEqual(['草稿保存失败：write failed']);
  });

  it('prunes only on foreground activity and uses flush when the application becomes hidden', async () => {
    const events: string[] = [];
    const lifecycle = new AppDraftLifecycle({ flush: async () => { events.push('flush'); }, prune: async () => { events.push('prune'); } }, () => {});
    await lifecycle.activity(false);
    await lifecycle.activity(true);
    await lifecycle.activity(false);
    expect(events).toEqual(['flush', 'prune', 'flush']);
  });

  it('reports cleanup failures while keeping lifecycle callbacks usable for the next foreground attempt', async () => {
    const errors: string[] = [];
    let failing = true;
    let cleanups = 0;
    const lifecycle = new AppDraftLifecycle({ flush: async () => {}, prune: async () => { cleanups += 1; if (failing) throw new Error('database unavailable'); } }, (message) => errors.push(message));
    await expect(lifecycle.activity(true)).resolves.toBe(false);
    failing = false;
    await expect(lifecycle.activity(true)).resolves.toBe(true);
    expect(cleanups).toBe(2);
    expect(errors).toEqual(['草稿清理失败：database unavailable']);
  });
});
