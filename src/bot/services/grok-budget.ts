import { raw } from "../storage";

// Deliberately leave room for CLI/dev requests, other projects and billing lag.
// A rolling 31-day window also covers the longest calendar month.
export const GROK_CONNECT_LIMIT = 400;
export const GROK_BACKGROUND_LIMIT = 160;

/**
 * Reserve one potential Connect API call globally, across all Vercel instances.
 * Count attempts, not successful responses: an uncertain outcome may be billed.
 * The existing private service_state table stores only timestamps/booleans.
 * ON CONFLICT locks the row and rechecks the budget atomically.
 */
export async function reserveGrokConnectRequest(
  background: boolean,
): Promise<boolean> {
  const result = await raw(
    `INSERT INTO service_state(key,value)
     VALUES ('grok-connect-budget-v1',jsonb_build_array(jsonb_build_object(
       'at',EXTRACT(EPOCH FROM statement_timestamp()),'background',$1::boolean)))
     ON CONFLICT(key) DO UPDATE SET value=(
       SELECT COALESCE(jsonb_agg(entry),'[]'::jsonb)
       FROM jsonb_array_elements(service_state.value) AS entries(entry)
       WHERE (entry->>'at')::numeric>EXTRACT(EPOCH FROM statement_timestamp()-interval '31 days')
     ) || excluded.value
     WHERE (
       SELECT count(*)<$2::integer
         AND (NOT $1::boolean OR count(*) FILTER (WHERE (entry->>'background')::boolean)<$3::integer)
       FROM jsonb_array_elements(service_state.value) AS entries(entry)
       WHERE (entry->>'at')::numeric>EXTRACT(EPOCH FROM statement_timestamp()-interval '31 days')
     )
     RETURNING key`,
    [background, GROK_CONNECT_LIMIT, GROK_BACKGROUND_LIMIT],
  );
  return result.rows.length === 1;
}
