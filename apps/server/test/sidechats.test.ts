import { describe, expect, it } from "vitest";
import { attachedSideChat, discoverAttachedSideChats, projectSideChatTurns } from "../src/sidechats.js";

const parent = "01a1f810-35c2-7f52-a25c-2185875bec4b";
const child = "01a1f810-399b-7641-a0f3-faf8f80330d7";

describe("authoritative side chat identity", () => {
  it("only groups attached or explicit native side chats, leaving ordinary forks and agents alone", () => {
    expect(attachedSideChat({ id: child, attachedToThreadId: parent, ephemeral: false })).toEqual({ parentThreadId: parent, persistent: true });
    expect(attachedSideChat({ id: child, forkedFromId: parent })).toBeNull();
    expect(attachedSideChat({ id: child, parentThreadId: parent, source: { subAgent: {} } })).toBeNull();
    expect(attachedSideChat({ id: child, sideConversation: true, ephemeral: true, sideConversationParentNavigationPath: `/local/${parent}` })).toEqual({ parentThreadId: parent, persistent: false });
  });
  it("keeps explicit orphans accessible and rejects foreign or malformed parent navigation", () => {
    for (const path of [`https://elsewhere/local/${parent}`, `/local/${parent}?hostId=remote`, `/local/../${parent}`, `/local/${child}`, "/local/not-a-uuid"]) {
      expect(attachedSideChat({ id: child, sideConversation: true, sideConversationParentNavigationPath: path })).toEqual({ parentThreadId: null, persistent: false });
    }
  });
});

describe("side chat display boundary", () => {
  it("cuts inherited turns and the injected boundary while retaining later questions", () => {
    const projection = projectSideChatTurns([
      { id: "ancestor", items: [{ type: "userMessage", content: [{ text: "parent question" }] }] },
      { id: "boundary", items: [{ type: "userMessage", content: [{ text: "Side conversation boundary.\n\nCodexRemote creation identity: create-id" }] }] },
      { id: "own", items: [{ type: "userMessage", content: [{ text: "side question" }] }] },
    ], { createId: "create-id", inheritedTurnId: "ancestor" });
    expect(projection).toEqual({ turns: [{ id: "own", items: [{ type: "userMessage", content: [{ text: "side question" }] }] }], hitBoundary: true });
  });
  it("uses the persisted inherited cutoff when injected context items are hidden from typed history", () => {
    const result = projectSideChatTurns([{ id: "older", items: [] }, { id: "ancestor", items: [] }, { id: "own", items: [{ type: "userMessage" }] }], { createId: "create-id", inheritedTurnId: "ancestor" });
    expect(result.turns.map(turn => turn.id)).toEqual(["own"]);
    expect(result.hitBoundary).toBe(true);
  });
});

describe("attached thread discovery", () => {
  it("scans attachment pages without hydrating history or accepting an unrelated child", async () => {
    const requests: unknown[] = [];
    const list = async (params: Record<string, unknown>) => {
      requests.push(params);
      return params.cursor ? { data: [{ id: child, attachedToThreadId: parent }], nextCursor: null }
        : { data: [{ id: "unrelated", attachedToThreadId: "other" }], nextCursor: "second" };
    };
    const result = await discoverAttachedSideChats(list, parent);
    expect(result).toMatchObject({ complete: true, children: [{ id: child, attachedToThreadId: parent }] });
    expect(requests).toEqual([
      { attachedToThreadId: parent, archived: false, cursor: null, limit: 100, useStateDbOnly: true },
      { attachedToThreadId: parent, archived: false, cursor: "second", limit: 100, useStateDbOnly: true },
    ]);
  });
  it("stops repeated cursors and reports an incomplete scan", async () => {
    let calls = 0;
    const result = await discoverAttachedSideChats(async () => { calls++; return { data: [], nextCursor: "same" }; }, parent);
    expect(calls).toBe(2);
    expect(result.complete).toBe(false);
  });
});
