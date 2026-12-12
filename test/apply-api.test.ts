import { afterEach, describe, expect, it, vi } from "vitest";
import { applyShow } from "../web/src/lib/api";
import { makeDraft, makeRemoteStatus } from "./test-helpers";

afterEach(() => vi.unstubAllGlobals());

const withStatus = {
  status: { draftHash: "draft", isDirty: true, draft: makeDraft(), lastApplied: null, applyInProgress: false },
  remoteStatus: makeRemoteStatus({ activeReleaseId: "old" }),
};

describe("apply API client", () => {
  it.each([
    [200, { kind: "applied", releaseId: "candidate" }],
    [500, { kind: "failed-before-activation", step: "transfer" }],
    [500, { kind: "unverified", releaseId: "candidate" }],
    [500, { kind: "local-record-failed", releaseId: "candidate", step: "history" }],
  ] as const)("returns the typed outcome and observation from HTTP %i", async (status, outcome) => {
    const body = { outcome, ...withStatus };
    const fetch = vi.fn(async () => Response.json(body, { status }));
    vi.stubGlobal("fetch", fetch);
    await expect(applyShow()).resolves.toEqual(body);
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/show/apply", { method: "POST" });
  });

  it("preserves verified Pi status when local status is missing", async () => {
    const body = {
      outcome: { kind: "applied", releaseId: "candidate" },
      status: null,
      remoteStatus: makeRemoteStatus({ state: "running", activeReleaseId: "candidate", verifiedReleaseId: "candidate", pid: 99 }),
    };
    const fetch = vi.fn(async () => Response.json(body));
    vi.stubGlobal("fetch", fetch);
    await expect(applyShow()).resolves.toEqual(body);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("recognizes the typed busy response without retrying", async () => {
    const body = { outcome: { kind: "busy" } };
    const fetch = vi.fn(async () => Response.json(body, { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    await expect(applyShow()).resolves.toEqual(body);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["lost delivery", () => { throw new Error("synthetic network loss"); }],
    ["malformed body", () => Response.json({ error: "server error" }, { status: 500 })],
    ["inconsistent status", () => Response.json({ outcome: { kind: "failed-before-activation", step: "transfer" }, ...withStatus })],
  ] as const)("treats %s as unverified, not as definite failure or success", async (_label, response) => {
    const fetch = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetch);
    await expect(applyShow()).resolves.toEqual({ outcome: { kind: "response-unverified" } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
