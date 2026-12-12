import { afterEach, describe, expect, it, vi } from "vitest";
import { controlDisplays, fetchDisplaysStatus, fetchShowManagerSnapshot } from "../web/src/lib/api";
import { makeDraft, makeRemoteStatus } from "./test-helpers";

const unknown = {
  version: 1, desired: "unknown", frameSchedule: "unknown", daytime: null,
  checkedAt: "2026-07-01T10:00:00Z", error: "Synthetic helper not installed",
  pi: { desired: "unknown", observed: "unknown", brightness: null, actualBrightness: null, restoreBrightness: null, error: "Unavailable" },
  frame: { desired: "unknown", observed: "unknown", error: "Unavailable" },
};

afterEach(() => vi.unstubAllGlobals());

describe("display browser API", () => {
  it("validates read-only status and mutation responses without replaying unknown outcomes", async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify(unknown)));
    vi.stubGlobal("fetch", fetch);
    expect(await fetchDisplaysStatus()).toEqual(unknown);
    expect(fetch).toHaveBeenLastCalledWith("/api/displays", { signal: null, cache: "no-store" });
    expect(await controlDisplays("resume")).toEqual(unknown);
    expect(fetch).toHaveBeenLastCalledWith("/api/displays", {
      method: "POST", headers: { "content-type": "application/json" }, body: '{"action":"resume"}',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed responses and transport errors without retry", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response('{"ok":true}'))
      .mockRejectedValueOnce(new Error("synthetic disconnect"));
    vi.stubGlobal("fetch", fetch);
    await expect(fetchDisplaysStatus()).rejects.toThrow();
    await expect(controlDisplays("off")).rejects.toThrow("synthetic disconnect");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not make the existing startup snapshot depend on the Pi display helper", async () => {
    const status = { draft: makeDraft(), draftHash: "draft", isDirty: true, lastApplied: null, remoteStatus: makeRemoteStatus(), applyInProgress: false };
    const fetch = vi.fn(async (url: string) => Response.json(url === "/api/status" ? status : {}));
    vi.stubGlobal("fetch", fetch);
    await fetchShowManagerSnapshot();
    expect(fetch.mock.calls.map(call => call[0])).toEqual([
      "/api/library", "/api/show", "/api/status", "/api/auth/qr-display",
    ]);
  });
});
