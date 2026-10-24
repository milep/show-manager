import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchPhotoframeTime } from "../web/src/lib/api";
import { startPhotoframeClock } from "../web/src/photoframe-clock";

const first = { imageVersion: null, now: "2026-10-22T12:00:01.000Z", time: "15:00:01" };
const second = { imageVersion: null, now: "2026-10-22T12:00:02.000Z", time: "15:00:02" };
let stop: (() => void) | undefined;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("photoframe clock", () => {
  it("immediately polls uncached host time and updates again without using device time", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json(second));
    vi.stubGlobal("fetch", fetch);
    const update = vi.fn();
    stop = startPhotoframeClock(update);
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenLastCalledWith(first);
    expect(fetch).toHaveBeenCalledWith("/api/photoframe/time", {
      cache: "no-store", signal: expect.any(AbortSignal),
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(update.mock.calls).toEqual([[first], [second]]);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports failed updates and recovers on the next poll", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json(first))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(Response.json(second)));
    const update = vi.fn();
    stop = startPhotoframeClock(update);
    await vi.advanceTimersByTimeAsync(2000);
    expect(update.mock.calls).toEqual([[first], [null], [second]]);
  });

  it("times out stuck requests without overlapping and resumes polling", async () => {
    const fetch = vi.fn((_url: RequestInfo, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }));
    vi.stubGlobal("fetch", fetch);
    const update = vi.fn();
    stop = startPhotoframeClock(update);
    await vi.advanceTimersByTimeAsync(4999);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(update).toHaveBeenCalledWith(null);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetch).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("aborts on disposal and ignores a late response without scheduling another poll", async () => {
    let resolve: ((response: Response) => void) | undefined;
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", vi.fn((_url: RequestInfo, init?: RequestInit) => {
      signal = init?.signal;
      return new Promise<Response>((done) => { resolve = done; });
    }));
    const update = vi.fn();
    stop = startPhotoframeClock(update);
    stop();
    expect(signal?.aborted).toBe(true);
    resolve?.(Response.json(first));
    await vi.advanceTimersByTimeAsync(10000);
    expect(update).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects malformed data, HTTP errors, and HTML instead of showing bogus time", async () => {
    const signal = new AbortController().signal;
    for (const response of [
      Response.json({ now: "not-a-date", time: "12:00:00" }),
      Response.json({ ...first, time: "99:99:99" }),
      Response.json({ error: "Trusted access required." }, { status: 403 }),
      new Response("<html>Login</html>"),
    ]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      await expect(fetchPhotoframeTime(signal)).rejects.toThrow();
    }
  });
});
