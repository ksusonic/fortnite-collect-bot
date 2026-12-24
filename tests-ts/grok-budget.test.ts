import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { invocation, raw } from "../src/bot/storage";
import {
  GROK_BACKGROUND_LIMIT,
  GROK_CONNECT_LIMIT,
  reserveGrokConnectRequest,
} from "../src/bot/services/grok-budget";

const url = process.env.TEST_DATABASE_URL;
const key = "grok-connect-budget-v1";
(url ? describe : describe.skip)("durable Grok credential budget", () => {
  beforeAll(() => {
    const target = new URL(url!);
    if (
      !["localhost", "127.0.0.1"].includes(target.hostname) ||
      target.pathname !== "/fortnite_test"
    )
      throw Error("disposable localhost fortnite_test required");
    process.env.DATABASE_URL = url;
    process.env.DATABASE_LOCAL_TEST = "1";
  });
  beforeEach(async () => {
    await invocation(null, () =>
      raw("DELETE FROM service_state WHERE key=$1", [key]),
    );
  });

  async function seed(count: number, background: boolean, old = false) {
    await invocation(null, () =>
      raw(
        `INSERT INTO service_state(key,value)
       SELECT $1,jsonb_agg(jsonb_build_object('at',EXTRACT(EPOCH FROM now()-$4::interval),'background',$3::boolean))
       FROM generate_series(1,$2::integer)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
        [key, count, background, old ? "32 days" : "1 hour"],
      ),
    );
  }
  const reserve = (bg: boolean) =>
    invocation(null, () => reserveGrokConnectRequest(bg));

  it("enforces the background budget across simultaneous instances and preserves foreground room", async () => {
    await seed(GROK_BACKGROUND_LIMIT - 1, true);
    expect(
      (await Promise.all([reserve(true), reserve(true), reserve(true)])).filter(
        Boolean,
      ),
    ).toHaveLength(1);
    expect(await reserve(true)).toBe(false);
    expect(await reserve(false)).toBe(true);
  });

  it("does not overshoot the overall allowance under concurrent reservations", async () => {
    await seed(GROK_CONNECT_LIMIT - 1, false);
    expect(
      (
        await Promise.all([reserve(false), reserve(false), reserve(false)])
      ).filter(Boolean),
    ).toHaveLength(1);
    expect(await reserve(false)).toBe(false);
  });

  it("prunes expired reservations and stores no credential material", async () => {
    await seed(GROK_CONNECT_LIMIT, true, true);
    expect(await reserve(true)).toBe(true);
    const value = (
      await invocation(null, () =>
        raw("SELECT value FROM service_state WHERE key=$1", [key]),
      )
    ).rows[0]!.value;
    expect(value).toEqual([{ at: expect.any(Number), background: true }]);
  });
});
