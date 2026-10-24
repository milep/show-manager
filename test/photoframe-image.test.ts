import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPhotoframeImage } from "../web/src/photoframe-image";

const version = "a".repeat(64);
const payload = { now: "2026-10-24T12:00:00.000Z", time: "12:00:00", imageVersion: version };
let stop: (() => void) | undefined;
beforeEach(() => vi.useFakeTimers());
afterEach(() => { stop?.(); stop = undefined; vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("photoframe image metadata polling", () => {
  it("polls only metadata at five seconds and reports versions for the renderer", async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json(payload));
    vi.stubGlobal("fetch", fetch);
    const update = vi.fn();
    stop = startPhotoframeImage(update);
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledExactlyOnceWith({ status: "ready", version });
    await vi.advanceTimersByTimeAsync(4999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith("/api/photoframe/time", { cache: "no-store", signal: expect.any(AbortSignal) });
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports offline without replacing the image and recovers on a later read", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(Response.json(payload)));
    const update = vi.fn();
    stop = startPhotoframeImage(update);
    await vi.advanceTimersByTimeAsync(5000);
    expect(update.mock.calls).toEqual([[{ status: "offline" }], [{ status: "ready", version }]]);
  });

  it("bounds a hung request and never overlaps polls", async () => {
    const fetch = vi.fn((_url: RequestInfo, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }));
    vi.stubGlobal("fetch", fetch);
    const update = vi.fn();
    stop = startPhotoframeImage(update);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({ status: "offline" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetch).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts on disposal and ignores late completion without new timers", async () => {
    let resolve!: (response: Response) => void;
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", vi.fn((_url: RequestInfo, init?: RequestInit) => {
      signal = init?.signal;
      return new Promise<Response>(done => { resolve = done; });
    }));
    const update = vi.fn();
    stop = startPhotoframeImage(update);
    stop();
    expect(signal?.aborted).toBe(true);
    resolve(Response.json(payload));
    await vi.advanceTimersByTimeAsync(10000);
    expect(update).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
