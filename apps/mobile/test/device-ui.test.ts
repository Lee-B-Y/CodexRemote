import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DeviceManager, DeviceSwitcher } from '../src/components/DeviceManager';
import { SetupScreen } from '../src/components/SetupScreen';

const profiles = [
  { id: 'office', nickname: '工作电脑', serverUrl: 'https://office.example' },
  { id: 'laptop', nickname: '笔记本', serverUrl: 'https://laptop.example' },
];

describe('saved device controls', () => {
  it('offers a labelled home selector and management entry even while offline', () => {
    const html = renderToStaticMarkup(createElement(DeviceSwitcher, {
      profiles, activeProfileId: 'office', onSelect() {}, onManage() {},
    }));
    expect(html).toContain('aria-label="当前电脑"');
    expect(html).toContain('value="office" selected=""');
    expect(html).toContain('工作电脑');
    expect(html).toContain('笔记本');
    expect(html).toContain('管理设备');
    expect(html).not.toContain('disabled');
  });

  it('shows separate connect, edit and delete actions and keeps app updates reachable', () => {
    const html = renderToStaticMarkup(createElement(DeviceManager, {
      profiles, activeProfileId: 'office', onSelect: async () => {}, onEdit() {}, onAdd() {}, onDelete: async () => {},
    }));
    expect(html).toContain('添加电脑');
    expect(html).toContain('office.example');
    expect(html).toContain('laptop.example');
    expect(html).toContain('编辑 工作电脑');
    expect(html).toContain('删除 笔记本');
    expect(html).toContain('应用更新');
  });

  it('edits a device nickname alongside its server and token while preserving the update panel', () => {
    const html = renderToStaticMarkup(createElement(SetupScreen, {
      initialDevice: { ...profiles[0]!, pairingToken: 'test-only-token' }, onSaved() {},
    }));
    expect(html).toContain('设备昵称');
    expect(html).toContain('value="工作电脑"');
    expect(html).toContain('value="https://office.example"');
    expect(html).toContain('应用更新');
  });
});
