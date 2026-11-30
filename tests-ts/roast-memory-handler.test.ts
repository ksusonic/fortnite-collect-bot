import { DEFAULT_ROAST_POLICY } from "../src/bot/services/roast-policy";
import { Bot } from "grammy";
import type { Update } from "grammy/types";
import { beforeEach, expect, it, vi } from "vitest";
import { registerHandlers } from "../src/bot/handlers";

const state = vi.hoisted(() => ({
  enabled: true,
  reply: "<sharp reply>",
  failSend: false,
  events: [] as string[],
  generate: vi.fn(),
  store: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock("../src/bot/storage", () => ({
  maybeCurrent: () => undefined,
  getRoastState: () => ({}),
  getSessions: () => new Map(),
}));
vi.mock("../src/bot/services/chat-access", () => ({
  isChatApproved: async () => true,
}));
vi.mock("../src/bot/services/roast-profile", () => ({
  loadRoastProfile: async () => ({
    preferences: { proactive: state.enabled },
    pending_question: null,
    last_evaluated_at: null,
  }),
  saveRoastProfile: vi.fn(),
}));
vi.mock("../src/bot/flags", () => ({
  getRoastPolicy: async () => DEFAULT_ROAST_POLICY,
}));
vi.mock("../src/bot/work", () => ({
  valueCheckpoint: async (_name: string, factory: () => unknown) => factory(),
  externalCheckpoint: async (name: string, factory: () => Promise<unknown>) => {
    state.events.push(name);
    return factory();
  },
}));
vi.mock("../src/bot/roast", () => ({
  rememberMessage: vi.fn(),
  rememberBotMessage: vi.fn(),
  rememberRoastMessage: vi.fn(),
  isRoastMessage: () => false,
  shouldRoast: () => true,
  TELEGRAM_MAX_MESSAGE_LEN: 4096,
  generateRoastDecision: (...args: unknown[]) => state.generate(...args),
}));
vi.mock("../src/bot/memory", () => ({
  storeMemoryTurn: (...args: unknown[]) => state.store(...args),
  confirmMemoryTurn: (...args: unknown[]) => state.confirm(...args),
}));

function bot() {
  const instance = new Bot("123:fake", {
    botInfo: {
      id: 123,
      is_bot: true,
      first_name: "Fort",
      username: "fort_test_bot",
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false,
      can_connect_to_business: false,
      has_main_web_app: false,
      has_topics_enabled: false,
      allows_users_to_create_topics: false,
      can_manage_bots: false,
      supports_join_request_queries: false,
      supports_guest_queries: false,
      needs_inline_query_location: false,
      has_topic_sidebar: false,
    },
  });
  instance.api.config.use(async (_previous, method, payload) => {
    state.events.push(method);
    if (method === "sendMessage") {
      if (state.failSend) throw new Error("Telegram failed");
      expect((payload as { text: string }).text).toBe("&lt;sharp reply&gt;");
      return {
        ok: true,
        result: {
          message_id: 43,
          date: 1,
          chat: { id: -100, type: "supergroup" },
        },
      } as never;
    }
    return { ok: true, result: true } as never;
  });
  registerHandlers(instance);
  return instance;
}
const update: Update = {
  update_id: 1,
  message: {
    message_id: 42,
    date: 1,
    chat: { id: -100, type: "supergroup", title: "Friends" },
    from: { id: 7, is_bot: false, first_name: "one" },
    text: "play?",
  },
};

beforeEach(() => {
  state.enabled = true;
  state.failSend = false;
  state.events = [];
  state.generate
    .mockReset()
    .mockResolvedValue({ action: "reply", text: state.reply });
  state.store.mockReset().mockResolvedValue({ eventId: "event" });
  state.confirm.mockReset().mockResolvedValue("empty");
});

it("passes Telegram identity to generation and stores only after a successful send", async () => {
  await bot().handleUpdate(update);
  expect(state.generate).toHaveBeenCalledWith(
    -100,
    "one",
    "play?",
    expect.any(Number),
    expect.objectContaining({ proactive: true }),
    false,
    null,
    42,
    undefined,
    undefined,
    7,
  );
  expect(state.store).toHaveBeenCalledWith(-100, 7, "play?", state.reply, 42);
  expect(state.confirm).toHaveBeenCalledWith("event");
  expect(state.events).toEqual([
    "adaptive-roast-v1",
    "sendMessage",
    "roast-memory-add",
    "roast-memory-confirm",
  ]);
});

it("replays old boolean checkpoints without confirming a missing event ID", async () => {
  state.store.mockResolvedValue(true);
  await bot().handleUpdate(update);
  expect(state.confirm).not.toHaveBeenCalled();
});

it("skips confirmation when Mem0 did not accept the write", async () => {
  state.store.mockResolvedValue(null);
  await bot().handleUpdate(update);
  expect(state.confirm).not.toHaveBeenCalled();
});

it("does not store turns when Telegram send fails", async () => {
  state.failSend = true;
  await expect(bot().handleUpdate(update)).rejects.toThrow("Telegram failed");
  expect(state.store).not.toHaveBeenCalled();
});

it("does not generate or store when roast is disabled", async () => {
  state.enabled = false;
  await bot().handleUpdate(update);
  expect(state.generate).not.toHaveBeenCalled();
  expect(state.store).not.toHaveBeenCalled();
});

it("does not store a failed generation", async () => {
  state.generate.mockResolvedValue(null);
  await bot().handleUpdate(update);
  expect(state.store).not.toHaveBeenCalled();
  expect(state.events).not.toContain("sendMessage");
});
