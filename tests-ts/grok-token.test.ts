import { beforeEach, afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sdk: vi.fn(),
  evict: vi.fn(),
  reserve: vi.fn(),
  log: vi.fn(),
}));
vi.mock("@vercel/connect", () => ({
  getTokenResponse: mocks.sdk,
  deleteTokenCacheEntry: mocks.evict,
}));
vi.mock("../src/bot/services/grok-budget", () => ({
  reserveGrokConnectRequest: mocks.reserve,
}));
vi.mock("../src/bot/logging", () => ({ logEvent: mocks.log }));

const now = 1_800_000_000_000;
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(now);
  mocks.reserve.mockResolvedValue(true);
  mocks.sdk.mockResolvedValue({ token: "secret", expiresAt: now + 60_000 });
});
afterEach(() => vi.restoreAllMocks());

it("coalesces concurrent requests and reuses a token for all app purposes", async () => {
  const { getGrokToken } = await import("../src/bot/services/grok-token");
  expect(
    await Promise.all([
      getGrokToken("conversation-agent"),
      getGrokToken("gathering"),
      getGrokToken("memory"),
    ]),
  ).toEqual(["secret", "secret", "secret"]);
  expect(await getGrokToken("stats")).toBe("secret");
  expect(mocks.reserve).toHaveBeenCalledExactlyOnceWith(false);
  expect(mocks.sdk).toHaveBeenCalledExactlyOnceWith(
    "grok/fortnite-collect-bot",
    { subject: { type: "app" } },
  );
  expect(JSON.stringify(mocks.log.mock.calls)).not.toContain("secret");
  vi.mocked(Date.now).mockReturnValue(now + 35_000);
  mocks.sdk.mockResolvedValue({
    token: "replacement",
    expiresAt: now + 120_000,
  });
  expect(await getGrokToken("memory")).toBe("replacement");
  expect(mocks.reserve).toHaveBeenLastCalledWith(true);
  expect(mocks.sdk).toHaveBeenCalledTimes(2);
});

it("does not call Connect after the durable limit denies a request", async () => {
  mocks.reserve.mockResolvedValue(false);
  const { getGrokToken } = await import("../src/bot/services/grok-token");
  await expect(getGrokToken("memory")).rejects.toThrow("budget exhausted");
  expect(mocks.sdk).not.toHaveBeenCalled();
  expect(mocks.reserve).toHaveBeenCalledWith(true);
});

it("lets foreground use its reserved capacity after a concurrent background denial", async () => {
  mocks.reserve.mockImplementation(async (background: boolean) => !background);
  const { getGrokToken } = await import("../src/bot/services/grok-token");
  const results = await Promise.allSettled([
    getGrokToken("memory"),
    getGrokToken("gathering"),
  ]);
  expect(results[0]!.status).toBe("rejected");
  expect(results[1]).toEqual({ status: "fulfilled", value: "secret" });
  expect(mocks.reserve.mock.calls).toEqual([[true], [false]]);
  expect(mocks.sdk).toHaveBeenCalledOnce();
});

it("evicts only the rejected token and requests a replacement", async () => {
  const { getGrokToken, invalidateGrokToken } =
    await import("../src/bot/services/grok-token");
  const token = await getGrokToken("gathering");
  invalidateGrokToken("another token");
  expect(await getGrokToken("gathering")).toBe(token);
  expect(mocks.evict).not.toHaveBeenCalled();
  invalidateGrokToken(token);
  expect(mocks.evict).toHaveBeenCalledExactlyOnceWith(
    "grok/fortnite-collect-bot",
    { subject: { type: "app" } },
  );
  mocks.sdk.mockResolvedValue({
    token: "replacement",
    expiresAt: now + 60_000,
  });
  expect(await getGrokToken("gathering")).toBe("replacement");
});

it("backs off after provider credential errors without leaking raw errors", async () => {
  mocks.sdk.mockRejectedValueOnce(new Error("secret upstream error"));
  const { getGrokToken } = await import("../src/bot/services/grok-token");
  await expect(getGrokToken("memory")).rejects.toThrow(
    "Grok connection unavailable",
  );
  await expect(getGrokToken("conversation-agent")).rejects.toThrow(
    "Grok connection unavailable",
  );
  expect(mocks.reserve).toHaveBeenCalledOnce();
  expect(mocks.sdk).toHaveBeenCalledOnce();
  vi.mocked(Date.now).mockReturnValue(now + 61_000);
  mocks.sdk.mockResolvedValue({ token: "new", expiresAt: now + 120_000 });
  expect(await getGrokToken("conversation-agent")).toBe("new");
});
