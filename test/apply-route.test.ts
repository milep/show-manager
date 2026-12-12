import { rm } from "node:fs/promises";
import path from "node:path";
import request from "supertest";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createApp, createAppServices } from "../server/src/app";
import { RaspController } from "../server/src/services/rasp-controller";
import { makeConfig, makeDraft, makeLastApplied, makeTempPaths, seedLibrary } from "./test-helpers";

async function fixture() {
  const paths = await makeTempPaths();
  onTestFinished(() => rm(paths.root, { recursive: true, force: true }));
  const config = makeConfig(paths.root);
  const services = createAppServices(config, paths);
  onTestFinished(() => services.youtubeStore.close());
  const { store } = services;
  await seedLibrary(paths, store);
  const draft = makeDraft({ playlist: [{ id: "item-1", sourceMediaId: "media-1" }] });
  await store.saveDraftShow(draft);
  const previous = await store.saveLastApplied(makeLastApplied());
  let uploadedRelease: string | undefined;
  let activeRelease = previous.applyId;
  const transfer = vi.fn(async (_release: string) => {});
  const raspController = new RaspController(config, paths, store, async (command, args) => {
    if (command === "scp") {
      const source = args.at(-2);
      if (!source) throw new Error("Missing release upload");
      const next = path.basename(path.dirname(source));
      await transfer(next);
      uploadedRelease = next;
      return { stdout: "", stderr: "" };
    }
    if (command === "ssh") {
      const shell = args.at(-1) ?? "";
      if (uploadedRelease && shell.includes("ln -sfn ") && shell.includes("/releases/" + uploadedRelease)
          && shell.includes("/active/run-show.sh") && shell.includes(" start && ")) {
        activeRelease = uploadedRelease;
      }
      return { stdout: "state=running release=" + activeRelease + " pid=99", stderr: "" };
    }
    throw new Error("Unexpected device command");
  });
  return { app: createApp({ ...services, raspController }), draft, previous, store, transfer };
}

describe("apply route", () => {
  it("rejects a second apply during an upload and marks the draft applied only on success", async () => {
    const { app, draft, previous, store, transfer } = await fixture();
    let releaseUpload = () => {};
    const held = new Promise<void>((resolve) => { releaseUpload = resolve; });
    transfer.mockReturnValueOnce(held);
    const first = request(app).post("/api/show/apply").timeout({ deadline: 4_000 }).then((response) => response);
    const pending: Promise<unknown>[] = [first];
    void first.catch(() => {}); // The request is checked below and drained in finally.
    try {
      await vi.waitFor(() => expect(transfer).toHaveBeenCalledTimes(1));
      const status = await request(app).get("/api/status").timeout({ deadline: 1_000 }).expect(200);
      expect(status.body).toMatchObject({ applyInProgress: true, isDirty: true, lastApplied: previous });
      let outcome: unknown;
      pending.push(request(app).post("/api/show/apply").timeout({ deadline: 4_000 }).then(
        (response) => { outcome = response.status; },
        (error: unknown) => { outcome = error; },
      ));
      // A wrongly queued request must not keep the first upload blocked.
      await vi.waitFor(() => expect(outcome).toBe(409), { timeout: 1_000 });
      expect(transfer).toHaveBeenCalledTimes(1);
      releaseUpload();
      const applied = await first;
      expect(applied.status).toBe(200);
      expect(applied.body).toMatchObject({ applyInProgress: false, isDirty: false, draft });
      const saved = await store.getLastApplied();
      expect(saved).toMatchObject({ applyId: transfer.mock.calls[0]?.[0], draftHash: applied.body.draftHash });
      expect(saved?.applyId).not.toBe(previous.applyId);
      expect(applied.body.remoteStatus).toMatchObject({ state: "running", activeReleaseId: saved?.applyId });
    } finally {
      releaseUpload();
      await Promise.allSettled(pending);
    }
  }, 8_000);

  it("preserves the previous release on transfer failure and permits an explicit retry", async () => {
    const { app, draft, previous, store, transfer } = await fixture();
    transfer.mockRejectedValueOnce(new Error("synthetic transfer failure"));
    const failed = await request(app).post("/api/show/apply").expect(500);
    expect(failed.body).toMatchObject({
      applyInProgress: false, isDirty: true, draft,
      lastApplied: { applyId: previous.applyId, draftHash: previous.draftHash, stderr: "synthetic transfer failure" },
      remoteStatus: { state: "running", activeReleaseId: previous.applyId },
    });
    expect(transfer).toHaveBeenCalledTimes(1);
    await expect(store.getLastApplied()).resolves.toEqual(failed.body.lastApplied);
    const retried = await request(app).post("/api/show/apply").expect(200);
    expect(retried.body.isDirty).toBe(false);
    expect(transfer).toHaveBeenCalledTimes(2);
  });
});
