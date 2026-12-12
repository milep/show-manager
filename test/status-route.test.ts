import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../server/src/app";
import { makeDraft, makeLastApplied, makeRemoteStatus } from "./test-helpers";

describe("status routes", () => {
  it("serves the plain-text liveness probe without reading saved state or the Pi", async () => {
    // Leave state and device services absent so an accidental read fails the probe.
    const app = createApp({} as never);
    await request(app).get("/status").expect(200).expect("Content-Type", /^text\/plain/).expect("ok");
  });

  it("reports unapplied changes, Pi status and active apply work", async () => {
    const app = createApp({
      config: {} as never,
      paths: {} as never,
      store: {
        getDraftShow: async () => makeDraft(),
        getLastApplied: async () => makeLastApplied({ draftHash: "other" }),
        getLibrary: async () => ({ items: [] }),
      } as never,
      mediaStore: {} as never,
      bundleService: {} as never,
      raspController: { status: async () => makeRemoteStatus({ state: "running" }) } as never,
      runtime: { applyInProgress: true },
    });

    const response = await request(app).get("/api/status");
    expect(response.status).toBe(200);
    expect(response.body.remoteStatus.state).toBe("running");
    expect(response.body.applyInProgress).toBe(true);
    expect(response.body.isDirty).toBe(true);
    expect(response.body.lastApplied.draftHash).toBe("other");
    expect(response.body.draftHash).toEqual(expect.stringMatching(/\S/));
    expect(response.body.draftHash).not.toBe("other");
  });
});
