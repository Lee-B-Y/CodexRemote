import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildThreadNavigation, ThreadList, ThreadFamilyPicker, sideChatFamily } from '../src/components/ThreadList';
import { ConversationSideChatNavigation } from '../src/components/ConversationScreen';
import type { RemoteThread } from '../src/types/protocol';

function thread(id: string, lastPromptAt: number, extra: Partial<RemoteThread> = {}): RemoteThread {
  return { id, title: id, preview: '', updatedAt: 9000, lastPromptAt, state: 'idle', unread: 0,
    cwd: 'D:/project', modelProvider: '', parentThreadId: null, agentNickname: null, agentRole: null,
    source: null, ...extra };
}

const main = thread('main', 10, { canCreateSideChat: true, historyMode: 'paginated' });
const oldSide = thread('older-side', 20, { sideChat: { parentThreadId: main.id, persistent: true }, state: 'running', unread: 4 });
const newSide = thread('newer-side', 30, { sideChat: { parentThreadId: main.id, persistent: false }, parentThreadId: main.id, state: 'waiting_input', unread: 2 });
const worker = thread('worker', 70, { parentThreadId: main.id, agentRole: 'worker' });
const guardian = thread('hidden', 80, { title: 'Guardian review', sideChat: { parentThreadId: main.id, persistent: true } });
const orphan = thread('orphan', 90, { sideChat: { parentThreadId: null, persistent: true } });
const missing = thread('missing-parent', 95, { parentThreadId: 'unavailable', sideChat: { parentThreadId: 'unavailable', persistent: true } });
const threads = [main, oldSide, newSide, worker, guardian, orphan, missing, thread('other-main', 15)];

function descendants(element: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(element)) return element.flatMap(descendants);
  if (!isValidElement<Record<string, unknown>>(element)) return [];
  return [element, ...descendants(element.props.children as ReactNode)];
}

describe('attached side chat directory', () => {
  it('keeps main ordering independent of side activity and ordinary subagent relations', () => {
    const navigation = buildThreadNavigation(threads, [{ id: 'p', name: 'Project', rootPaths: [], threadIds: ['main', 'newer-side'] }]);
    expect(navigation.recent.map((item) => item.id)).toEqual(['other-main', 'main']);
    expect(navigation.projects[0]?.items.map((item) => item.id)).toEqual(['main']);
    expect(navigation.childrenByParent.get('main')?.map((item) => item.id)).toEqual(['worker']);
    expect(navigation.sideChatsByParent.get('main')?.map((item) => item.id)).toEqual(['newer-side', 'older-side']);
  });

  it('retains side chats with unknown or unlisted parents as accessible pending associations', () => {
    const navigation = buildThreadNavigation(threads);
    expect(navigation.orphanSideChats.map((item) => item.id)).toEqual(['missing-parent', 'orphan']);
    const html = renderToStaticMarkup(createElement(ThreadList, { threads, phase: 'connected', phaseDetail: '',
      onSelect() {}, onCreate() {}, onSettings() {}, onReconnect() {} }));
    expect(html).toContain('aria-label="待关联的侧聊"');
    expect(html).toContain('missing-parent');
    expect(html).toContain('orphan');
    expect(html).not.toContain('Guardian review');
  });

  it('offers main and individually labelled side chats in project and recent rows without side rows', () => {
    const html = renderToStaticMarkup(createElement(ThreadList, { threads, projects: [{ id: 'p', name: 'Project', rootPaths: [], threadIds: ['main'] }], phase: 'connected', phaseDetail: '',
      onSelect() {}, onCreate() {}, onSettings() {}, onReconnect() {} }));
    expect([...html.matchAll(/aria-label="main，会话与侧聊"/g)]).toHaveLength(2);
    expect(html).toContain('value="newer-side"');
    expect(html).toContain('侧聊 · newer-side · 待输入 · 2 未读');
    expect(html).toContain('侧聊 · older-side · 执行中 · 4 未读');
    expect(html).not.toMatch(/<strong>newer-side<\/strong>/);
    expect(html).not.toContain('2 个 Subagent');
  });

  it('selects the actual side id and ignores unknown values instead of opening the parent', () => {
    const opened: string[] = [];
    const picker = ThreadFamilyPicker({ main, sideChats: [newSide, oldSide], selectedThreadId: oldSide.id, onSelect: (id) => opened.push(id) });
    const select = descendants(picker).find((element) => element.type === 'select')!;
    expect(select.props.value).toBe(oldSide.id);
    const change = select.props.onChange as (event: { target: { value: string } }) => void;
    change({ target: { value: newSide.id } });
    change({ target: { value: 'removed-side' } });
    expect(opened).toEqual(['newer-side']);
  });
});

describe('side chat conversation header', () => {
  it('resolves only explicit side metadata and uses current thread state even when the index is stale', () => {
    const current = { ...newSide, state: 'error' as const, unread: 0 };
    const family = sideChatFamily(current, threads);
    expect(family.main?.id).toBe('main');
    expect(family.sideChats.map((item) => [item.id, item.state, item.unread])).toEqual([
      ['newer-side', 'error', 0], ['older-side', 'running', 4],
    ]);
    expect(sideChatFamily(worker, threads).main?.id).toBe('worker');
    expect(sideChatFamily(orphan, threads).main).toBeUndefined();
  });

  it('opens the parent separately and creates under the main id when viewing a side chat', () => {
    const opened: string[] = [];
    const created: string[] = [];
    const content = ConversationSideChatNavigation({ thread: newSide, allThreads: threads, connected: true,
      onOpenThread: (id) => opened.push(id), onCreateSideChat: (id) => { created.push(id); return true; } });
    const elements = descendants(content);
    (elements.find((element) => element.props.className === 'sidechat-parent-link')!.props.onClick as () => void)();
    const create = elements.find((element) => element.props.className === 'sidechat-create-button')!;
    expect(create.props.disabled).toBe(false);
    (create.props.onClick as () => void)();
    expect(opened).toEqual(['main']);
    expect(created).toEqual(['main']);
    const html = renderToStaticMarkup(content);
    expect(html).toContain('所属主会话');
    expect(html).toContain('value="newer-side" selected=""');
  });

  it.each([
    { label: 'disconnected', connected: false, allThreads: threads },
    { label: 'unsupported legacy parent', connected: true, allThreads: [thread('main', 10), newSide] },
    { label: 'parent metadata missing', connected: true, allThreads: [newSide] },
    { label: 'creation pending', connected: true, allThreads: threads, sideChatCreating: true },
  ])('prevents creating when $label, including direct handler invocation', ({ connected, allThreads, sideChatCreating }) => {
    const created: string[] = [];
    const content = ConversationSideChatNavigation({ thread: newSide, allThreads, connected, sideChatCreating,
      onOpenThread() {}, onCreateSideChat: (id) => { created.push(id); return true; } });
    const create = descendants(content).find((element) => element.props.className === 'sidechat-create-button')!;
    expect(create.props.disabled).toBe(true);
    (create.props.onClick as () => void)();
    expect(created).toEqual([]);
  });
});
