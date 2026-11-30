import { splitRoster } from "../messages";
import { getSessions, query } from "../storage";
import {
  availability,
  clock,
  eveningEnd,
  gatheringGame,
  rosterTimes,
} from "./gathering";

export function currentGathering(chat: number, now: number) {
  const session = [...getSessions().values()].find(
    (item) =>
      item.chat_id === chat &&
      gatheringGame(item) === "fortnite" &&
      !item.is_closed &&
      !item.is_expired &&
      item.created_at <= now &&
      now < eveningEnd(item.created_at),
  );
  if (!session) return { status: "none" as const };

  const [squad, reserve] = splitRoster(session);
  const times = rosterTimes(session);
  const players = (roster: Map<number, string>) =>
    [...roster].map(([id, name]) => {
      const at = availability(session, id);
      return {
        name: name.slice(0, 128),
        ready: session.ready_players?.has(id) ?? false,
        available_msk:
          at !== undefined && Number.isFinite(at) ? clock(at) : null,
      };
    });
  return {
    status: "open" as const,
    squad: players(squad),
    reserve: players(reserve),
    earliest_start_msk: times.start === undefined ? null : clock(times.start),
    all_squad_available_msk:
      times.unknown === 0 && times.all !== undefined ? clock(times.all) : null,
  };
}

export async function weeklyGatherings(chat: number, now: number) {
  const from = now - 7 * 86400;
  const [counts] = await query<{
    created: number;
    with_two_or_more_humans: number;
    filled_four_player_squads: number;
    average_fill_seconds: number | null;
    fastest_fill_seconds: number | null;
  }>(
    `WITH gatherings AS (
       SELECT s.message_id,
              s.is_complete AND NOT s.is_expired AS filled,
              extract(epoch FROM s.completed_at - s.created_at) AS fill_seconds,
              count(r.user_id) AS human_signups
       FROM sessions s
       LEFT JOIN responses r ON r.chat_id = s.chat_id AND r.message_id = s.message_id
         AND r.response = 'go' AND NOT r.is_bot
       WHERE s.chat_id = $1
         AND s.created_at BETWEEN to_timestamp($2) AND to_timestamp($3)
         AND coalesce(s.gathering->>'game', 'fortnite') = 'fortnite'
       GROUP BY s.chat_id, s.message_id
     )
     SELECT count(*) AS created,
            count(*) FILTER (WHERE human_signups >= 2) AS with_two_or_more_humans,
            count(*) FILTER (WHERE filled) AS filled_four_player_squads,
            round(avg(fill_seconds) FILTER (WHERE filled)) AS average_fill_seconds,
            round(min(fill_seconds) FILTER (WHERE filled)) AS fastest_fill_seconds
     FROM gatherings`,
    [chat, from, now],
  );
  return {
    from: new Date(from * 1000).toISOString(),
    to: new Date(now * 1000).toISOString(),
    ...counts!,
  };
}
