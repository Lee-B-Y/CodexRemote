import { useEffect, useState } from 'react';
import { hasNewerUpdate, type AndroidUpdateManifest } from '../lib/appUpdateManifest';
import { checkForAppUpdate, getInstalledAppVersion, installAppUpdate, supportsAppUpdates, type InstalledAppVersion } from '../lib/appUpdates';
import './update-panel.css';

export function UpdatePanel() {
  const [installed, setInstalled] = useState<InstalledAppVersion | null>(null);
  const [release, setRelease] = useState<AndroidUpdateManifest | null>(null);
  const [busy, setBusy] = useState<'check' | 'install' | null>(null);
  const [message, setMessage] = useState('');
  const supported = supportsAppUpdates();

  useEffect(() => {
    if (!supported) return;
    let cancelled = false;
    void getInstalledAppVersion().then((version) => {
      if (!cancelled) setInstalled(version);
    }).catch(() => {
      if (!cancelled) setMessage('无法读取当前应用版本，请重启 App 后重试。');
    });
    return () => { cancelled = true; };
  }, [supported]);

  async function check() {
    setBusy('check');
    setMessage('');
    setRelease(null);
    try {
      const [current, latest] = await Promise.all([getInstalledAppVersion(), checkForAppUpdate()]);
      setInstalled(current);
      if (hasNewerUpdate(latest, current.versionCode)) {
        setRelease(latest);
        setMessage(`发现新版本 ${latest.versionName}（${latest.versionCode}）`);
      } else {
        setMessage('当前已是最新版本。');
      }
    } catch (reason) {
      setMessage(`检查更新失败：${reason instanceof Error ? reason.message : '请检查网络后重试'}`);
    } finally {
      setBusy(null);
    }
  }

  async function install() {
    if (!release) return;
    setBusy('install');
    setMessage('正在下载并验证安装包，请保持 App 打开…');
    try {
      const result = await installAppUpdate(release);
      setMessage(result.status === 'permissionRequired'
        ? '已打开本 App 的“安装未知应用”设置。允许后返回这里，再点“下载并安装”；系统仍会要求确认安装。'
        : '已打开系统安装界面，请确认安装；取消后可再次点击下载并安装。');
    } catch (reason) {
      setMessage(`更新失败：${reason instanceof Error ? reason.message : '请稍后重试'}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="app-update-panel" aria-labelledby="app-update-heading">
      <h2 id="app-update-heading">应用更新</h2>
      <p>通过云端独立更新入口检查新版本，电脑离线或桌面协议不兼容时也可使用。检查更新需要手机联网。</p>
      <p className="app-update-version">当前版本：{installed ? `${installed.versionName}（${installed.versionCode}）` : supported ? '读取中…' : '仅 Android App 支持'}</p>
      <div className="app-update-actions">
        <button className="secondary-button" type="button" disabled={!supported || busy !== null} onClick={() => void check()}>
          {busy === 'check' ? '正在检查…' : '检查应用更新'}
        </button>
        {release && <button className="primary-button" type="button" disabled={busy !== null} onClick={() => void install()}>
          {busy === 'install' ? '正在准备安装…' : '下载并安装'}
        </button>}
      </div>
      {release?.notes && <p className="app-update-notes">{release.notes}</p>}
      {message && <p className="app-update-status" role="status">{message}</p>}
    </section>
  );
}
