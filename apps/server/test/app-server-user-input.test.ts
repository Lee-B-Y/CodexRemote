import { describe, expect, it } from "vitest";
import { AppServerUserInputs } from "../src/app-server-user-input.js";

const question = { id: "q", type: "agentMessage", questions: [{ title: "Pick?", options: ["A", "B"] }] };
const active = { id: "turn-1", status: "inProgress", items: [question] };

describe("App Server async question ownership", () => {
  it("never grants answer authority from shared history alone", () => {
    const inputs = new AppServerUserInputs();
    expect(inputs.pending("thread")).toEqual([]);
    expect(inputs.identity("thread")).toBeUndefined();
  });

  it("keeps live questions when the persisted history has not caught up", () => {
    const inputs = new AppServerUserInputs(); inputs.acquire("thread", { turns: [active] });
    inputs.restore("thread", inputs.snapshot("thread")!, [{ id: "older", status: "completed", items: [] }]);
    expect(inputs.pending("thread")).toHaveLength(1);
    inputs.restore("thread", inputs.snapshot("thread")!, [{ ...active, items: [] }]);
    expect(inputs.pending("thread")).toHaveLength(1);
  });

  it("does not resurrect a question after a new turn or interrupted turn races a history read", () => {
    const inputs = new AppServerUserInputs(); inputs.acquire("thread", { turns: [active] });
    const before = inputs.snapshot("thread")!;
    inputs.observe("turn/started", { threadId: "thread", turn: { id: "turn-2", status: "inProgress", items: [] } });
    inputs.restore("thread", before, [active]);
    inputs.observe("item/completed", { threadId: "thread", turnId: "turn-1", item: question });
    expect(inputs.pending("thread")).toEqual([]);
    inputs.acquire("thread", { turns: [active] });
    inputs.observe("turn/completed", { threadId: "thread", turn: { id: "turn-1", status: "interrupted", items: [] } });
    expect(inputs.pending("thread")).toEqual([]);
  });

  it("retains async questions after normal completion and accepts a structured answer", () => {
    const inputs = new AppServerUserInputs(); inputs.acquire("thread", { turns: [active] });
    inputs.observe("turn/completed", { threadId: "thread", turn: { id: "turn-1", status: "completed", items: [] } });
    expect(inputs.pending("thread")).toHaveLength(1);
    inputs.observe("item/completed", { threadId: "thread", turnId: "turn-1", item: { id: "answer", type: "steeringUserMessage", status: "accepted", input: [{ type: "text", text: '<send_user_message_question_reply>\n[{"questionItemId":"[\\"request_user_input_async\\",\\"q\\",0]","question":"Pick?","answer":"A"}]\n</send_user_message_question_reply>' }] } });
    expect(inputs.pending("thread")).toEqual([]);
  });

  it("invalidates ownership and stale snapshots across unload and restart", () => {
    const inputs = new AppServerUserInputs(); inputs.acquire("thread", { turns: [active] });
    const before = inputs.snapshot("thread")!, owner = inputs.identity("thread");
    inputs.observe("thread/status/changed", { threadId: "thread", status: { type: "notLoaded" } });
    expect(inputs.pending("thread")).toEqual([]);
    inputs.acquire("thread", { turns: [] });
    inputs.restore("thread", before, [active]);
    expect(inputs.pending("thread")).toEqual([]);
    expect(inputs.identity("thread")).not.toEqual(owner);
    inputs.clear(); expect(inputs.identity("thread")).toBeUndefined();
  });
});
