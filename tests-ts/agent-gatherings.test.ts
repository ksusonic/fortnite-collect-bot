import { afterEach, describe, expect, it, vi } from "vitest";
import { newSession, type Session } from "../src/bot/db";
import * as storage from "../src/bot/storage";
import {
  currentGathering,
  weeklyGatherings,
} from "../src/bot/services/agent-gatherings";

const chat = -10087601;
const now = Date.parse("2026-11-30T18:00:00+03:00") / 1000;
const week = 7 * 86400;

function session(message: number, fields: Partial<Session> = {}) {
  return newSession({
    message_id: message,
    chat_id: chat,
    initiator_id: 1,
    initiator_name: "Автор",
    created_at: now - 1800,
    ...fields,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("shows only the current chat's open Fortnite card, in card and reserve order", () => {
  const active = session(7, {
    go_players: new Map([
      [8, "Маша"],
      [7, "Костя"],
      [6, "Лена"],
      [5, "Ира"],
      [4, "Боря"],
    ]),
    ready_players: new Set([7]),
    availability: new Map([[7, now]]),
    player_slots: new Map([[8, "19:30"]]),
  });
  const sessions = new Map(
    [
      session(1, { chat_id: chat - 1 }),
      session(2, {
        gathering: { game: "warcraft", prompts: {}, revisions: {} },
      }),
      session(3, { is_closed: true }),
      session(4, { is_expired: true }),
      session(5, { created_at: now - 86400 }),
      session(6, { created_at: now + 10 }),
      active,
    ].map((item) => [String(item.message_id), item]),
  );
  vi.spyOn(storage, "getSessions").mockReturnValue(sessions);
  expect(currentGathering(chat, now)).toEqual({
    status: "open",
    squad: [
      { name: "Маша", ready: false, available_msk: "19:30" },
      { name: "Костя", ready: true, available_msk: "18:00" },
      { name: "Лена", ready: false, available_msk: null },
      { name: "Ира", ready: false, available_msk: null },
    ],
    reserve: [{ name: "Боря", ready: false, available_msk: null }],
    earliest_start_msk: "18:00",
    all_squad_available_msk: null,
  });
  expect(currentGathering(chat, now + 6 * 3600)).toEqual({ status: "none" });
});

const testUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!testUrl)("weekly gathering tool with Postgres", () => {
  it("counts Fortnite cards created in the rolling week and human signups in this chat", async () => {
    const target = new URL(testUrl!);
    if (
      !["localhost", "127.0.0.1"].includes(target.hostname) ||
      target.pathname !== "/fortnite_test"
    )
      throw new Error("disposable localhost fortnite_test required");
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("DATABASE_LOCAL_TEST", "1");
    await storage.invocation(chat, async () => {
      await storage.raw("BEGIN");
      try {
        await storage.raw(
          `INSERT INTO sessions
             (chat_id, message_id, initiator_id, initiator_name, created_at, completed_at, is_complete, is_closed, gathering)
           VALUES
             ($1, 1, 1, 'A', to_timestamp($3), to_timestamp($3 + 300), true, true, '{}'),
             ($1, 2, 1, 'B', to_timestamp($4), null, false, false, '{"game":"fortnite"}'),
             ($1, 3, 1, 'C', to_timestamp($3 - 1), null, false, true, '{}'),
             ($1, 4, 1, 'D', to_timestamp($4 + 1), null, false, true, '{}'),
             ($1, 5, 1, 'E', to_timestamp($4), null, false, true, '{"game":"warcraft"}'),
             ($2, 2, 1, 'F', to_timestamp($4), null, false, true, '{}')`,
          [chat, chat - 1, now - week, now],
        );
        await storage.raw(
          `INSERT INTO responses (chat_id, message_id, user_id, user_name, response, responded_at, is_bot)
           VALUES ($1, 1, 1, 'A', 'go', now(), false), ($1, 1, 2, 'B', 'go', now(), false),
                  ($1, 2, 1, 'A', 'go', now(), false), ($1, 2, 2, 'Bot', 'go', now(), true),
                  ($1, 2, 3, 'C', 'pass', now(), false), ($2, 2, 4, 'D', 'go', now(), false)`,
          [chat, chat - 1],
        );
        expect(await weeklyGatherings(chat, now)).toEqual({
          from: new Date((now - week) * 1000).toISOString(),
          to: new Date(now * 1000).toISOString(),
          created: 2,
          with_two_or_more_humans: 1,
          filled_four_player_squads: 1,
          average_fill_seconds: 300,
          fastest_fill_seconds: 300,
        });
        expect(await weeklyGatherings(chat - 2, now)).toMatchObject({
          created: 0,
          average_fill_seconds: null,
          fastest_fill_seconds: null,
        });
      } finally {
        await storage.raw("ROLLBACK");
      }
    });
  });
});
