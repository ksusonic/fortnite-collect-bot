import { beforeEach, expect, it, vi } from "vitest";
import { getToken } from "@vercel/connect";
import { scopedFetch } from "../src/bot/transport";
import {
  agentProviderOptions,
  createAgentModel,
} from "../src/bot/services/agent-model";

vi.mock("@vercel/connect", () => ({ getToken: vi.fn() }));
vi.mock("../src/bot/transport", () => ({ scopedFetch: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

it("uses the app connector lazily for stateless native tool calls", async () => {
  vi.mocked(getToken).mockResolvedValue("test-connector-token");
  vi.mocked(scopedFetch).mockResolvedValue(
    Response.json({
      object: "response",
      status: "completed",
      output: [
        {
          type: "function_call",
          id: "fc1",
          call_id: "call1",
          name: "gathering",
          arguments: "{}",
          status: "completed",
        },
      ],
    }),
  );
  const model = createAgentModel();
  expect(getToken).not.toHaveBeenCalled();
  expect(scopedFetch).not.toHaveBeenCalled();
  const result = await model.doGenerate({
    prompt: [{ role: "user", content: [{ type: "text", text: "Кто готов?" }] }],
    tools: [
      { type: "function", name: "gathering", inputSchema: { type: "object" } },
    ],
    providerOptions: agentProviderOptions,
  });
  const [url, init] = vi.mocked(scopedFetch).mock.calls[0]!;
  expect(url).toBe("https://api.x.ai/v1/responses");
  expect(getToken).toHaveBeenCalledWith("grok/fortnite-collect-bot", {
    subject: { type: "app" },
  });
  expect(new Headers(init?.headers).get("Authorization")).toBe(
    "Bearer test-connector-token",
  );
  expect(JSON.parse(String(init?.body))).toMatchObject({
    model: "grok-4.7",
    store: false,
    parallel_tool_calls: false,
    reasoning: { effort: "low" },
    tools: [{ type: "function", name: "gathering" }],
  });
  expect(result.content).toContainEqual({
    type: "tool-call",
    toolCallId: "call1",
    toolName: "gathering",
    input: "{}",
  });
});

it.each(["empty", "failed"])(
  "reports an unavailable %s connector before sending chat data",
  async (outcome) => {
    if (outcome === "failed")
      vi.mocked(getToken).mockRejectedValue(new Error("sensitive details"));
    else vi.mocked(getToken).mockResolvedValue("");
    await expect(createAgentModel().doGenerate({ prompt: [] })).rejects.toEqual(
      Error("Grok connection unavailable"),
    );
    expect(scopedFetch).not.toHaveBeenCalled();
  },
);
