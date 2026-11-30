import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, expect, it, vi } from "vitest";
import { runConversationAgent } from "../src/bot/services/conversation-agent";
import { createAgentModel } from "../src/bot/services/agent-model";
import {
  currentGathering,
  weeklyGatherings,
} from "../src/bot/services/agent-gatherings";
import { searchSources } from "../src/bot/services/conversation-store";
import { DEFAULT_ROAST_POLICY } from "../src/bot/services/roast-policy";
import type { ConversationInput } from "../src/bot/services/conversation-model";

vi.mock("../src/bot/services/agent-model", () => ({
  createAgentModel: vi.fn(),
  agentProviderOptions: {},
}));
vi.mock("../src/bot/services/agent-gatherings", () => ({
  currentGathering: vi.fn(),
  weeklyGatherings: vi.fn(),
}));
vi.mock("../src/bot/services/conversation-store", () => ({
  searchSources: vi.fn(),
}));
vi.mock("../src/bot/work", () => ({
  externalCheckpoint: (_name: string, run: () => Promise<unknown>) => run(),
}));

const input: ConversationInput = {
  text: "Грок, что со сбором?",
  user: 1,
  now: 123456,
  addressed: true,
  recipient: "bot",
  operation: "reply",
  preferences: DEFAULT_ROAST_POLICY.defaults,
  pending: null,
  history: [],
  candidates: [],
  memories: [],
  allowed_reactions: [],
  allow_proactive_reply: true,
};
const scope = { chat: -17, thread: 4 };
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};
const reply = { action: "reply", text: "Сбор ещё не открыт.", sources: [] };
function answer(decision: unknown = reply) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(decision) }],
    finishReason: { unified: "stop" as const, raw: "completed" },
    usage,
    warnings: [],
  };
}
function read(toolName: string, args: unknown = {}, id = toolName) {
  return {
    content: [
      {
        type: "tool-call" as const,
        toolCallId: id,
        toolName,
        input: JSON.stringify(args),
      },
    ],
    finishReason: { unified: "tool-calls" as const, raw: "completed" },
    usage,
    warnings: [],
  };
}
function script(
  ...turns: Array<ReturnType<typeof answer> | ReturnType<typeof read>>
) {
  const model = new MockLanguageModelV4({ doGenerate: turns });
  vi.mocked(createAgentModel).mockReturnValue(model);
  return model;
}
beforeEach(() => vi.resetAllMocks());

it("answers without a lookup and keeps unaddressed and memory commands outside the agent", async () => {
  const model = script(answer());
  for (const data of [
    { ...input, addressed: false },
    { ...input, operation: "forget" as const },
    { ...input, recipient: "other" as const },
  ]) {
    expect((await runConversationAgent(data, scope)).decision).toBeNull();
  }
  expect((await runConversationAgent(input, scope)).decision).toEqual(reply);
  expect(model.doGenerateCalls).toHaveLength(1);
  expect(searchSources).not.toHaveBeenCalled();
  expect(currentGathering).not.toHaveBeenCalled();
});
it("passes a scoped observation back to the model and stops at the read budget", async () => {
  const model = script(
    read("current_gathering"),
    read("search_chat", { queries: ["время"] }),
    read("weekly_gatherings"),
  );
  vi.mocked(currentGathering).mockReturnValue({ status: "none" });
  vi.mocked(searchSources).mockResolvedValue([]);
  expect((await runConversationAgent(input, scope)).decision).toBeNull();
  expect(currentGathering).toHaveBeenCalledWith(scope.chat, input.now);
  expect(searchSources).toHaveBeenCalledWith(
    scope.chat,
    scope.thread,
    input.now,
    { queries: ["время"] },
  );
  expect(model.doGenerateCalls[1]!.prompt.at(-1)).toMatchObject({
    role: "tool",
    content: [
      {
        toolName: "current_gathering",
        output: { value: JSON.stringify({ facts: { status: "none" } }) },
      },
    ],
  });
  expect(model.doGenerateCalls[2]!.toolChoice).toEqual({ type: "none" });
  expect(weeklyGatherings).not.toHaveBeenCalled();
});
it.each([
  ["current_gathering", { chat: -999 }],
  ["search_chat", { queries: ["ok"], thread: 9 }],
  ["search_chat", { queries: ["a", "b", "c", "d"] }],
  ["search_chat", { queries: [], after: 2, before: 1 }],
  ["send_message", { text: "hi" }],
])("rejects unauthorized or invalid %s calls", async (name, args) => {
  script(read(String(name), args));
  expect((await runConversationAgent(input, scope)).decision).toBeNull();
  expect(currentGathering).not.toHaveBeenCalled();
  expect(searchSources).not.toHaveBeenCalled();
});
it("rejects invented citations and settings changes following tool output", async () => {
  vi.mocked(searchSources).mockResolvedValue([]);
  for (const proposal of [
    { ...reply, sources: ["s:999"] },
    { action: "update", text: "Готово", patch: { proactive: false } },
  ]) {
    script(read("search_chat", { queries: ["вечер"] }), answer(proposal));
    expect((await runConversationAgent(input, scope)).decision).toBeNull();
  }
});
it("treats a failed read as unavailable without sending raw diagnostics to the model", async () => {
  const model = script(read("weekly_gatherings"));
  vi.mocked(weeklyGatherings).mockRejectedValue(
    Error("private database diagnostic"),
  );
  expect((await runConversationAgent(input, scope)).decision).toBeNull();
  expect(model.doGenerateCalls).toHaveLength(1);
});
