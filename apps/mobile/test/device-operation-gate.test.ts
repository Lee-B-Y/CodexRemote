import { describe, expect, it } from 'vitest';
import { DeviceOperationGate } from '../src/lib/deviceRuntime';

describe('exclusive device operations', () => {
  it('blocks switching or deleting while a delayed nickname save still owns device A', async () => {
    const gate = new DeviceOperationGate();
    let release!: () => void;
    let selected = { id: 'A', nickname: 'Office' };
    let nativeDevice = 'A';
    let deleted = false;
    const rename = gate.run(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      selected = { id: 'A', nickname: '工作电脑' };
    });
    expect(gate.busy).toBe(true);
    await expect(gate.run(async () => { selected = { id: 'B', nickname: 'Laptop' }; nativeDevice = 'B'; })).rejects.toThrow('设备操作正在进行');
    await expect(gate.run(async () => { deleted = true; })).rejects.toThrow('设备操作正在进行');
    expect(selected.id).toBe('A');
    expect(nativeDevice).toBe('A');
    expect(deleted).toBe(false);
    release();
    await rename;
    expect(selected).toEqual({ id: 'A', nickname: '工作电脑' });
    expect(gate.busy).toBe(false);
    await gate.run(async () => { selected = { id: 'B', nickname: 'Laptop' }; nativeDevice = 'B'; });
    expect(selected.id).toBe('B');
    expect(nativeDevice).toBe('B');
  });

  it('releases exclusivity after a failed save so the next explicit switch can proceed', async () => {
    const gate = new DeviceOperationGate();
    await expect(gate.run(async () => { throw new Error('save failed'); })).rejects.toThrow('save failed');
    expect(gate.busy).toBe(false);
    await expect(gate.run(async () => 'B')).resolves.toBe('B');
  });
});
