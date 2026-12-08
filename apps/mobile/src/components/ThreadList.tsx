import { useEffect, useMemo, useState } from 'react';
import { threadStateLabel } from '../hooks/useRemote';
import type { ConnectionPhase, RemoteThread } from '../types/protocol';
import { ConnectionStatus } from './ConnectionStatus';
import { ElapsedTime } from './ElapsedTime';
import { ChevronDownIcon, ChevronUpIcon, FolderClosedIcon, FolderOpenIcon, HelpCircleIcon, PlusIcon, SettingsIcon } from './Icons';
import { isGuardianThread } from '../lib/threadVisibility';
import {comparePromptTime,promptTime} from '../lib/threadOrder';
import type { DeviceProfile } from '../lib/configStore';
import { DeviceSwitcher } from './DeviceManager';
import '../project-navigation.css';
import '../sidechat-navigation.css';

export const PROJECT_COLLAPSE_STORAGE_KEY = 'codex-mobile.project-collapse.v1';
export const PROJECT_VISIBLE_THREAD_LIMIT = 5;

type ProjectCollapsePreferences = Record<string, boolean>;
type ProjectCollapseStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface DesktopProject {
  id: string;
  name: string;
  rootPaths: string[];
  threadIds: string[];
}

export interface ProjectThreadGroup {
  project: DesktopProject;
  items: RemoteThread[];
}

function browserStorage(): ProjectCollapseStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readProjectCollapsePreferences(storage: ProjectCollapseStorage | null = browserStorage()): ProjectCollapsePreferences {
  if (!storage) return {};
  try {
    const parsed = JSON.parse(storage.getItem(PROJECT_COLLAPSE_STORAGE_KEY) ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(([key, collapsed]) => key.length > 0 && typeof collapsed === 'boolean'),
    );
  } catch {
    return {};
  }
}

export function writeProjectCollapsePreferences(
  preferences: ProjectCollapsePreferences,
  storage: ProjectCollapseStorage | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(PROJECT_COLLAPSE_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Browsing storage can be unavailable or full; folding must remain usable in memory.
  }
}

export function buildThreadNavigation(threads: RemoteThread[], projects: DesktopProject[] = []): {
  projects: ProjectThreadGroup[];
  recent: RemoteThread[];
  childrenByParent: Map<string, RemoteThread[]>;
  sideChatsByParent: Map<string, RemoteThread[]>;
  orphanSideChats: RemoteThread[];
} {
  const visible = threads.filter((thread) => !isGuardianThread(thread)).sort(comparePromptTime);
  const recent = visible.filter((thread) => !thread.sideChat && !thread.parentThreadId);
  const childrenByParent = new Map<string, RemoteThread[]>();
  const sideChatsByParent = new Map<string, RemoteThread[]>();
  const orphanSideChats: RemoteThread[] = [];
  const visibleById = new Map(visible.map((thread) => [thread.id, thread]));
  for (const thread of visible) {
    if (thread.sideChat) {
      const parentId = thread.sideChat.parentThreadId;
      const parent = parentId ? visibleById.get(parentId) : undefined;
      if (!parent || parent.id === thread.id || parent.sideChat) {
        orphanSideChats.push(thread);
      } else {
        const sideChats = sideChatsByParent.get(parent.id) ?? [];
        sideChats.push(thread);
        sideChatsByParent.set(parent.id, sideChats);
      }
      continue;
    }
    if (!thread.parentThreadId) continue;
    const children = childrenByParent.get(thread.parentThreadId) ?? [];
    children.push(thread);
    childrenByParent.set(thread.parentThreadId, children);
  }
  return {
    projects: projects.map((project) => {
      const assigned = new Set(project.threadIds);
      const items = recent.filter((thread) => assigned.has(thread.id));
      return { project, items };
    }),
    recent,
    childrenByParent,
    sideChatsByParent,
    orphanSideChats,
  };
}

export function sideChatFamily(thread: RemoteThread, threads: RemoteThread[]): {
  main: RemoteThread | undefined;
  sideChats: RemoteThread[];
} {
  const currentThreads = threads.filter((candidate) => candidate.id !== thread.id).concat(thread);
  const parentId = thread.sideChat?.parentThreadId;
  const main = thread.sideChat
    ? currentThreads.find((candidate) => candidate.id === parentId && candidate.id !== thread.id && !candidate.sideChat && !isGuardianThread(candidate))
    : thread;
  const sideChats = main ? currentThreads.filter((candidate) => candidate.sideChat?.parentThreadId === main.id && !isGuardianThread(candidate)).sort(comparePromptTime) : [];
  return { main, sideChats };
}

export function ThreadFamilyPicker({ main, sideChats, selectedThreadId, onSelect, compact = false }: {
  main: RemoteThread;
  sideChats: RemoteThread[];
  selectedThreadId: string;
  onSelect: (threadId: string) => void;
  compact?: boolean;
}) {
  const choices = [main, ...sideChats];
  return (
    <label className={`thread-family-picker${compact ? ' thread-family-picker-compact' : ''}`}>
      {compact && <span aria-hidden="true">{sideChats.length} 侧聊 <ChevronDownIcon /></span>}
      <select
        aria-label={`${main.title || '未命名任务'}，会话与侧聊`}
        value={selectedThreadId}
        onChange={(event) => {
          const id = event.target.value;
          if (id !== selectedThreadId && choices.some((choice) => choice.id === id)) onSelect(id);
        }}
      >
        {choices.map((choice, index) => <option key={choice.id} value={choice.id}>
          {`${index === 0 ? '主会话' : '侧聊'} · ${choice.title || '未命名任务'} · ${threadStateLabel(choice.state)}${choice.unread ? ` · ${choice.unread} 未读` : ''}`}
        </option>)}
      </select>
    </label>
  );
}

export function projectThreadWindow(items: RemoteThread[], expanded: boolean): RemoteThread[] {
  return expanded ? items : items.slice(0, PROJECT_VISIBLE_THREAD_LIMIT);
}

export function projectCollapsed(
  projectKey: string,
  preferences: ProjectCollapsePreferences,
): boolean {
  return preferences[projectKey] === true;
}

export function toggleProjectCollapsePreference(
  projectKey: string,
  preferences: ProjectCollapsePreferences,
): ProjectCollapsePreferences {
  return {
    ...preferences,
    [projectKey]: !projectCollapsed(projectKey, preferences),
  };
}

interface ThreadListProps {
  threads: RemoteThread[];
  projects?: DesktopProject[];
  phase: ConnectionPhase;
  phaseDetail: string;
  onSelect: (threadId: string) => void;
  onCreate: () => void;
  onSettings: () => void;
  onReconnect: () => void;
  deviceProfiles?: DeviceProfile[];
  activeProfileId?: string;
  onSelectDevice?: (id: string) => void;
}

function relativeTime(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return '';
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return '刚刚';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时`;
  return `${Math.floor(seconds / 86400)} 天`;
}

function FolderIcon({ open = false }: { open?: boolean }) {
  return open
    ? <FolderOpenIcon className="project-folder-icon" />
    : <FolderClosedIcon className="project-folder-icon" />;
}

function ThreadRow({
  thread,
  childrenByParent,
  sideChatsByParent,
  depth,
  onSelect,
  expandedParents,
  onToggleChildren,
}: {
  thread: RemoteThread;
  childrenByParent: Map<string, RemoteThread[]>;
  sideChatsByParent: Map<string, RemoteThread[]>;
  depth: number;
  onSelect: (threadId: string) => void;
  expandedParents: Set<string>;
  onToggleChildren: (threadId: string) => void;
}) {
  const children = childrenByParent.get(thread.id) ?? [];
  const sideChats = sideChatsByParent.get(thread.id) ?? [];
  const isAgent = !thread.sideChat && Boolean(thread.parentThreadId || thread.agentNickname || thread.agentRole);
  const childrenCollapsed = !expandedParents.has(thread.id);
  const needsAttention = thread.state === 'waiting_approval' || thread.state === 'waiting_input' || thread.state === 'error';
  const rowStyle = {
    '--thread-indent': `${Math.min(depth, 4) * 14}px`,
  } as React.CSSProperties;

  return (
    <>
      <div className="thread-family-row">
        <button
          className={`thread-card ${isAgent ? 'thread-card-agent' : ''}`}
          style={rowStyle}
          type="button"
          title={isAgent && thread.agentRole ? `${thread.title} · ${thread.agentRole}` : thread.title}
          onClick={() => onSelect(thread.id)}
        >
          <span className={`thread-state state-${thread.state}`} aria-label={threadStateLabel(thread.state)}><span /></span>
          <span className="thread-main">
            <span className="thread-title-row">
              <strong>{isAgent ? thread.agentNickname || thread.title || 'Subagent' : thread.title || '未命名任务'}</strong>
              {needsAttention && <span className={`state-label state-label-${thread.state}`}>{threadStateLabel(thread.state)}</span>}
              <span className="thread-time">{thread.state === 'running' && thread.currentTurnStartedAt
                ? <ElapsedTime startedAt={thread.currentTurnStartedAt} />
                : promptTime(thread)>0 ? relativeTime(promptTime(thread)) : ''}</span>
            </span>
          </span>
          {Boolean(thread.unread) && <span className="unread-badge">{thread.unread}</span>}
        </button>
        {sideChats.length > 0 && <ThreadFamilyPicker main={thread} sideChats={sideChats} selectedThreadId={thread.id} onSelect={onSelect} compact />}
      </div>
      {children.length > 0 && (
        <button
          className="subagent-toggle"
          style={rowStyle}
          type="button"
          onClick={() => onToggleChildren(thread.id)}
          aria-expanded={!childrenCollapsed}
        >
          <span>{childrenCollapsed ? '展开' : '收起'} {children.length} 个 Subagent</span>
          <span aria-hidden="true">{childrenCollapsed ? <ChevronDownIcon /> : <ChevronUpIcon />}</span>
        </button>
      )}
      {!childrenCollapsed && children.map((child) => (
        <ThreadRow
          key={child.id}
          thread={child}
          childrenByParent={childrenByParent}
          sideChatsByParent={sideChatsByParent}
          depth={depth + 1}
          onSelect={onSelect}
          expandedParents={expandedParents}
          onToggleChildren={onToggleChildren}
        />
      ))}
    </>
  );
}

export function ThreadList({ threads, projects, phase, phaseDetail, onSelect, onCreate, onSettings, onReconnect, deviceProfiles, activeProfileId, onSelectDevice }: ThreadListProps) {
  const [expandedParents, setExpandedParents] = useState<Set<string>>(new Set());
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());
  const [projectCollapsePreferences, setProjectCollapsePreferences] = useState<ProjectCollapsePreferences>(
    () => readProjectCollapsePreferences(),
  );
  useEffect(() => {
    writeProjectCollapsePreferences(projectCollapsePreferences);
  }, [projectCollapsePreferences]);

  const toggleChildren = (threadId: string) => {
    setExpandedParents((current) => {
      const next = new Set(current);
      if (next.has(threadId)) next.delete(threadId);
      else next.add(threadId);
      return next;
    });
  };

  const navigation = useMemo(() => buildThreadNavigation(threads, projects), [threads, projects]);
  const { projects: groups, recent, childrenByParent, sideChatsByParent, orphanSideChats } = navigation;

  const toggleProject = (projectKey: string) => {
    setProjectCollapsePreferences((current) => toggleProjectCollapsePreference(projectKey, current));
  };

  const toggleProjectRows = (projectId: string) => {
    setExpandedProjects((current) => {
      const next = new Set(current);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  return (
    <main className={`app-screen thread-screen${deviceProfiles && activeProfileId && onSelectDevice ? ' has-device-switcher' : ''}`}>
      <header className="top-bar thread-top-bar">
        <div className="app-identity">
          <img src="/logo.svg?v=4" alt="" className="top-logo" />
          <div>
            <strong>Codex Remote</strong>
            <span>项目与最近会话</span>
          </div>
        </div>
        <div className="top-actions">
          <button className="icon-button" type="button" onClick={onSettings} aria-label="连接设置"><SettingsIcon /></button>
          <button className="new-thread-button" type="button" onClick={onCreate} disabled={phase !== 'connected'}>
            <PlusIcon /> <span>新任务</span>
          </button>
        </div>
      </header>

      {deviceProfiles && activeProfileId && onSelectDevice && <DeviceSwitcher profiles={deviceProfiles} activeProfileId={activeProfileId} onSelect={onSelectDevice} onManage={onSettings} />}

      <div className="status-row">
        <ConnectionStatus phase={phase} detail={phaseDetail} onReconnect={onReconnect} />
        <span className="thread-count">{groups.length} 个项目 · {recent.length} 个会话</span>
      </div>

      {recent.some((thread) => thread.state === 'not_loaded') && (
        <details className="state-scope-note">
          <summary><HelpCircleIcon /><span>“未载入”表示什么？</span></summary>
          <p>这是 Codex app-server 返回的明确状态：任务存在，但当前没有驻留运行时。打开任务后，手机会优先通过 Desktop IPC 跟随桌面 owner，并显示执行、审批、等待输入或空闲状态。</p>
        </details>
      )}

      <section className="thread-list" aria-label="任务列表">
        {groups.length > 0 && (
          <section className="project-navigation-section" aria-label="项目">
            <h2 className="project-navigation-title">项目</h2>
            {groups.map(({ project, items }) => {
              const preferenceKey = `project:${project.id}`;
              const collapsed = projectCollapsed(preferenceKey, projectCollapsePreferences);
              const rootsLabel = project.rootPaths.join('\n');
              const rowsExpanded = expandedProjects.has(project.id);
              const visibleItems = projectThreadWindow(items, rowsExpanded);
              return (
                <section className={`project-group ${collapsed ? 'project-group-collapsed' : ''}`} key={project.id}>
                  <header className="project-heading">
                    <button
                      className="project-heading-button"
                      type="button"
                      title={rootsLabel || undefined}
                      onClick={() => toggleProject(preferenceKey)}
                      aria-expanded={!collapsed}
                      aria-label={`${project.name}，${items.length} 个会话，${collapsed ? '展开项目' : '折叠项目'}`}
                    >
                      <span className="project-heading-copy">
                        <FolderIcon open={!collapsed} />
                        <strong>{project.name}</strong>
                      </span>
                      <span className="project-heading-meta">
                        <span className="project-task-count">{items.length}</span>
                        <span className="project-chevron" aria-hidden="true"><ChevronDownIcon /></span>
                      </span>
                    </button>
                  </header>
                  {!collapsed && (
                    <div className="project-threads" id={`project-threads-${project.id}`}>
                      {items.length === 0 && <p className="project-navigation-empty">暂无会话</p>}
                      {visibleItems.map((thread) => (
                        <ThreadRow key={thread.id} thread={thread} childrenByParent={childrenByParent} sideChatsByParent={sideChatsByParent} depth={0} onSelect={onSelect} expandedParents={expandedParents} onToggleChildren={toggleChildren} />
                      ))}
                      {items.length > PROJECT_VISIBLE_THREAD_LIMIT && (
                        <button
                          className="project-more-button"
                          type="button"
                          onClick={() => toggleProjectRows(project.id)}
                          aria-expanded={rowsExpanded}
                          aria-controls={`project-threads-${project.id}`}
                          aria-label={`${project.name}，${rowsExpanded ? '收起显示' : '展开显示'} ${items.length} 个会话`}
                        >
                          <span>{rowsExpanded ? '收起显示' : '展开显示'}</span>
                          {!rowsExpanded && <span className="project-more-count">+{items.length - PROJECT_VISIBLE_THREAD_LIMIT}</span>}
                          <span aria-hidden="true">{rowsExpanded ? <ChevronUpIcon /> : <ChevronDownIcon />}</span>
                        </button>
                      )}
                    </div>
                  )}
                </section>
              );
            })}
          </section>
        )}
        {orphanSideChats.length > 0 && <section className="project-navigation-section orphan-sidechats" aria-label="待关联的侧聊">
          <h2 className="project-navigation-title">侧聊 · 待关联</h2>
          <p className="sidechat-association-note">暂无主会话信息，可直接打开。</p>
          <div className="recent-list-card">
            {orphanSideChats.map((thread) => <ThreadRow key={thread.id} thread={thread} childrenByParent={childrenByParent} sideChatsByParent={sideChatsByParent} depth={0} onSelect={onSelect} expandedParents={expandedParents} onToggleChildren={toggleChildren} />)}
          </div>
        </section>}
        <section className="project-navigation-section recent-navigation" aria-label="最近">
          <h2 className="project-navigation-title">最近</h2>
          {recent.length === 0 && orphanSideChats.length === 0 ? (
            <div className="empty-state">
              <div className="empty-glyph" aria-hidden="true"><span /></div>
              <h2>{phase === 'connected' ? '暂无任务' : '正在等待 Codex'}</h2>
              <p>{phase === 'connected' ? '创建任务，或等待电脑端的任务同步到这里。' : '连接就绪后，历史任务会自动显示。'}</p>
            </div>
          ) : (
            <div className="recent-list-card">
              {recent.map((thread) => (
                <ThreadRow key={thread.id} thread={thread} childrenByParent={childrenByParent} sideChatsByParent={sideChatsByParent} depth={0} onSelect={onSelect} expandedParents={expandedParents} onToggleChildren={toggleChildren} />
              ))}
            </div>
          )}
        </section>
      </section>
    </main>
  );
}
