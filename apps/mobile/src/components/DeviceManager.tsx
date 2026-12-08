import { useState } from 'react';
import type { DeviceProfile } from '../lib/configStore';
import { MonitorIcon } from './Icons';
import { UpdatePanel } from './UpdatePanel';
import './device-profiles.css';

interface DeviceSwitcherProps {
  profiles: DeviceProfile[];
  activeProfileId: string;
  disabled?: boolean;
  onSelect: (id: string) => void;
  onManage: () => void;
}

export function DeviceSwitcher({ profiles, activeProfileId, disabled, onSelect, onManage }: DeviceSwitcherProps) {
  return (
    <div className="device-switcher">
      <label><MonitorIcon className="device-switcher-icon" /><span>电脑</span><select aria-label="当前电脑" value={activeProfileId} disabled={disabled} onChange={(event) => onSelect(event.target.value)}>
        {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.nickname}</option>)}
      </select></label>
      <button type="button" onClick={onManage} disabled={disabled}>管理设备</button>
    </div>
  );
}

interface DeviceManagerProps {
  profiles: DeviceProfile[];
  activeProfileId: string | null;
  busy?: boolean;
  error?: string;
  onSelect: (id: string) => Promise<void>;
  onEdit: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
  onAdd: () => void;
  onBack?: () => void;
}

export function DeviceManager({ profiles, activeProfileId, busy, error, onSelect, onEdit, onDelete, onAdd, onBack }: DeviceManagerProps) {
  const [actionError, setActionError] = useState('');
  async function perform(operation: () => Promise<void>) {
    setActionError('');
    try { await operation(); } catch (reason) { setActionError(reason instanceof Error ? reason.message : '设备操作失败'); }
  }
  return (
    <main className="setup-screen"><section className="setup-card device-manager">
      <header className="device-manager-heading"><div><p className="eyebrow">设备</p><h1>我的电脑</h1></div>
        {onBack && <button className="secondary-button" type="button" onClick={onBack} disabled={busy}>返回</button>}
      </header>
      <p className="setup-intro">保存多台电脑或 Bridge，选择一台连接。设备离线时也可编辑连接信息。</p>
      {(error || actionError) && <p className="form-error" role="alert">{error || actionError}</p>}
      {busy && <p className="device-switch-status" role="status">正在切换设备…</p>}
      <div className="saved-device-list">
        {profiles.map((profile) => (
          <article className={`saved-device${profile.id === activeProfileId ? ' is-active' : ''}`} key={profile.id}>
            <div className="saved-device-copy"><strong><MonitorIcon />{profile.nickname}</strong><small>{profile.serverUrl}</small></div>
            {profile.id === activeProfileId && <span className="device-current">当前设备</span>}
            <div className="saved-device-actions">
              <button className="secondary-button" type="button" disabled={busy} onClick={() => void perform(() => onSelect(profile.id))}>{profile.id === activeProfileId ? '返回会话' : '连接'}</button>
              <button type="button" disabled={busy} aria-label={`编辑 ${profile.nickname}`} onClick={() => onEdit(profile.id)}>编辑</button>
              <button type="button" disabled={busy} className="device-delete" aria-label={`删除 ${profile.nickname}`} onClick={() => {
                if (window.confirm(`删除“${profile.nickname}”的本机连接信息？电脑上的会话不会删除。`)) void perform(() => onDelete(profile.id));
              }}>删除</button>
            </div>
          </article>
        ))}
        {profiles.length === 0 && <p className="device-empty">尚未保存电脑。添加地址和配对令牌即可连接。</p>}
      </div>
      <button className="primary-button" type="button" onClick={onAdd} disabled={busy}>添加电脑</button>
      <UpdatePanel />
    </section></main>
  );
}
