import { describe, expect, it } from 'vitest';
import { applyPendingMessageDeltas, reconcileMessages, reconcileThreadSnapshot } from '../src/hooks/useRemote';
import { upsertThreadMessage } from '../src/lib/messageOrder';
import { sanitizeMessagesByThread } from '../src/lib/remoteCache';
import type { RemoteMessage } from '../src/types/protocol';

const oldTurn = '01a20310-19b2-7ea1-b80e-619ea08961e3';
const recentTurn = '01a23f4c-975d-7aa2-a933-dcca1bf42a98';
const message = (id: string, turnId: string, role: RemoteMessage['role'] = 'assistant'): RemoteMessage => ({
  id, threadId: 'chat', turnId, role, content: id, createdAt: Date.now(), timestampSource: 'live', status: 'complete',
});
const ids = (messages: RemoteMessage[]) => messages.map(item => item.id);

describe('history and late events', () => {
  it('inserts a delayed tool completion into its own turn and deduplicates a replay', () => {
    const current = [message('old-question', oldTurn, 'user'), message('recent-answer', recentTurn)];
    const late = message('tool-completion', oldTurn, 'tool');
    const arrived = upsertThreadMessage(current, late);
    expect(ids(upsertThreadMessage(arrived, { ...late, turnId: undefined })))
      .toEqual(['old-question', 'tool-completion', 'recent-answer']);
  });

  it('places late streaming deltas ahead of the current turn, including with no old items loaded', () => {
    const output = applyPendingMessageDeltas({ chat: [message('recent-answer', recentTurn)] }, [{
      threadId: 'chat', turnId: oldTurn, itemId: 'late-answer', delta: 'replayed', role: 'assistant', createdAt: Date.now(),
    }]);
    expect(ids(output.chat!)).toEqual(['late-answer', 'recent-answer']);
  });

  it('merges a disjoint reconnect snapshot into history without moving it below a later turn', () => {
    const current = [message('recent-answer', recentTurn)];
    const late = [message('old-question', oldTurn, 'user'), message('old-answer', oldTurn)];
    expect(ids(reconcileMessages(current, late))).toEqual(['old-question', 'old-answer', 'recent-answer']);
    expect(ids(reconcileThreadSnapshot(current, late))).toEqual(['old-question', 'old-answer', 'recent-answer']);
  });

  it('repairs a misplaced cached reply and keeps only one copy across pagination and reconnect', () => {
    const oldAnswer = message('old-answer', oldTurn);
    const hydrated = sanitizeMessagesByThread({
      chat: [message('old-question', oldTurn, 'user'), message('recent-answer', recentTurn), oldAnswer, oldAnswer],
    }).chat!;
    expect(ids(hydrated)).toEqual(['old-question', 'old-answer', 'recent-answer']);
    const page = [message('old-question', oldTurn, 'user'), oldAnswer];
    const afterHistory = reconcileMessages(hydrated, page, 'prepend');
    expect(ids(reconcileThreadSnapshot(afterHistory, page))).toEqual(['old-question', 'old-answer', 'recent-answer']);
  });

  it('uses the wire sequence when a snapshot provides the order', () => {
    const original = [message('second-on-wire', oldTurn), message('first-on-wire', recentTurn)];
    const wire = [...original].reverse();
    expect(ids(reconcileThreadSnapshot(original, wire))).toEqual(['first-on-wire', 'second-on-wire']);
  });
});
