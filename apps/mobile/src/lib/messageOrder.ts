import type { RemoteMessage } from '../types/protocol';

const UUID_V7 = /^([\da-f]{8})-([\da-f]{4})-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

function turnTimestamp(message: RemoteMessage): number | undefined {
  const uuid = message.turnId?.match(UUID_V7);
  // A replay's arrival time says nothing about where its turn belongs.
  if (uuid) return Number.parseInt(uuid[1]! + uuid[2]!, 16);
  const time = message.turnStartedAt ?? (message.timestampSource === 'turn' ? message.createdAt : undefined);
  return typeof time === 'number' && Number.isFinite(time) && time > 0 ? time : undefined;
}

interface TurnGroup {
  turnId?: string;
  time?: number;
  messages: RemoteMessage[];
}

/** Keep a turn contiguous without sorting its items by ID or arrival time. */
export function orderThreadMessages(messages: RemoteMessage[], canonical: RemoteMessage[] = []): RemoteMessage[] {
  const groups: TurnGroup[] = [];
  const byTurn = new Map<string, TurnGroup>();
  for (const message of messages) {
    const turnId = message.turnId;
    const previous = turnId ? byTurn.get(turnId) : undefined;
    if (previous) {
      previous.messages.push(message);
      previous.time ??= turnTimestamp(message);
    } else {
      const group = { turnId, time: turnTimestamp(message), messages: [message] };
      groups.push(group);
      if (turnId) byTurn.set(turnId, group);
    }
  }

  // Only place turns with a reliable clock here. Local notices and opaque turn
  // IDs without a start time keep their relative positions.
  const timed = groups.filter(group => group.turnId && group.time !== undefined);
  timed.sort((a, b) => a.time! - b.time!);
  let timedIndex = 0;
  const ordered = groups.map(group => group.turnId && group.time !== undefined ? timed[timedIndex++]! : group);

  // The incoming page or snapshot takes precedence for the turns it contains.
  const canonicalIds = new Set(canonical.flatMap(message => message.turnId ? [message.turnId] : []));
  const canonicalGroups = [...canonicalIds].flatMap(id => {
    const group = byTurn.get(id);
    return group ? [group] : [];
  });
  let canonicalIndex = 0;
  return ordered.flatMap(group => (group.turnId && canonicalIds.has(group.turnId)
    ? canonicalGroups[canonicalIndex++]!
    : group).messages);
}

export function upsertThreadMessage(messages: RemoteMessage[], message: RemoteMessage): RemoteMessage[] {
  const index = messages.findIndex(item => item.id === message.id);
  if (index === -1) return orderThreadMessages([...messages, message]);
  const updated = [...messages];
  // The completed event may omit its turn ID. Keep the one already attached.
  updated[index] = { ...message, turnId: message.turnId ?? messages[index]!.turnId,
    turnStartedAt: message.turnStartedAt ?? messages[index]!.turnStartedAt };
  return orderThreadMessages(updated);
}
