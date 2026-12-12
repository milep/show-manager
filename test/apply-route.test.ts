import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import request from "supertest";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createApp, createAppServices } from "../server/src/app";
import { RaspController } from "../server/src/services/rasp-controller";
import type { CommandRunner } from "../server/src/services/run-command";
import { makeConfig, makeDraft, makeLastApplied, makeTempPaths, seedLibrary } from "./test-helpers";

async function fixture() {
  const paths = await makeTempPaths();
  const config = makeConfig(paths.root);
  const services = createAppServices(config, paths);
  onTestFinished(async () => {
    services.youtubeStore.close();
    await rm(paths.root, { recursive: true, force: true });
  });
  const { store } = services;
  await seedLibrary(paths, store);
  const draft = makeDraft({ playlist: [{ id: "item-1", sourceMediaId: "media-1" }] });
  await store.saveDraftShow(draft);
  const previous = await store.saveLastApplied(makeLastApplied());
  let uploadedRelease: string | undefined;
  let activeRelease = previous.applyId;
  const transfer = vi.fn(async (_release: string) => {});
  const activate = vi.fn(async (release: string) => `stopped\nstate=running release=${release} pid=99 verified=${release}`);
  const observe = vi.fn(async (release: string) => `state=running release=${release} pid=99 verified=${release}`);
  const stage = vi.fn(async () => {});
  const run = vi.fn<CommandRunner>(async (command, args) => {
    if (command === "scp") {
      const source = args.at(-2);
      if (!source) throw new Error("Missing release upload");
      const next = path.basename(path.dirname(source));
      await transfer(next);
      uploadedRelease = next;
      return { stdout: "", stderr: "" };
    }
    if (command === "ssh" && args.at(-1) === "status") {
      return { stdout: await observe(activeRelease), stderr: "" };
    }
    const shell = args.at(-1) ?? "";
    if (command === "ssh" && uploadedRelease && shell.includes("ln -sfn ") && shell.includes("/releases/" + uploadedRelease)
        && shell.includes("/active/run-show.sh") && shell.includes(" start && ")) {
      activeRelease = uploadedRelease;
      return { stdout: await activate(activeRelease), stderr: "" };
    }
    if (command === "ssh" && shell.includes("mkdir -p ")) {
      await stage();
      return { stdout: "", stderr: "" };
    }
    throw new Error("Unexpected device command");
  });
  const raspController = new RaspController(config, paths, store, run);
  return { app: createApp({ ...services, raspController }), draft, previous, store, paths, run, stage, transfer, activate, observe, auth: services.authService };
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
      expect(applied.body).toMatchObject({ outcome: { kind: "applied" }, status: { applyInProgress: false, isDirty: false, draft } });
      const saved = await store.getLastApplied();
      expect(saved).toMatchObject({ applyId: transfer.mock.calls[0]?.[0], draftHash: applied.body.status.draftHash });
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
      outcome: { kind: "failed-before-activation", step: "transfer" },
      status: { applyInProgress: false, isDirty: true, draft, lastApplied: previous },
      remoteStatus: { state: "running", activeReleaseId: previous.applyId },
    });
    expect(transfer).toHaveBeenCalledTimes(1);
    await expect(store.getLastApplied()).resolves.toEqual(previous);
    const retried = await request(app).post("/api/show/apply").expect(200);
    expect(retried.body.status.isDirty).toBe(false);
    expect(transfer).toHaveBeenCalledTimes(2);
  });

  it("rejects apply over public access with or without a QR session", async () => {
    const { app, auth, run } = await fixture();
    const publicApply = () => request(app).post("/api/show/apply").set("x-show-manager-access", "public");
    await publicApply().expect(401);
    const session = vi.spyOn(auth, "isValidSession").mockResolvedValue(true);
    try {
      await publicApply().expect(403);
    } finally {
      session.mockRestore();
    }
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["build", "staging"] as const)("reports a definite %s failure before transfer or activation", async (step) => {
    const { app, draft, previous, store, stage, transfer, activate } = await fixture();
    if (step === "build") {
      await store.saveDraftShow({ ...draft, playlist: [{ id: "missing", sourceMediaId: "missing" }] });
    } else {
      stage.mockRejectedValueOnce(new Error("synthetic staging failure"));
    }
    const failed = await request(app).post("/api/show/apply").expect(500);
    expect(failed.body).toMatchObject({
      outcome: { kind: "failed-before-activation", step },
      status: { applyInProgress: false, lastApplied: previous },
    });
    expect(transfer).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
    await expect(store.getLastApplied()).resolves.toEqual(previous);
  });

  it.each(["disconnected", "invalid receipt", "legacy receipt"])("confirms the running candidate after a %s", async (failure) => {
    const { app, store, paths, run, stage, transfer, activate, observe } = await fixture();
    if (failure === "disconnected") activate.mockRejectedValueOnce(new Error("synthetic SSH disconnect"));
    else activate.mockImplementationOnce(async (release) => "state=running release=" + release + (failure === "invalid receipt" ? " pid=0" : " pid=99"));
    const applied = await request(app).post("/api/show/apply").expect(200);
    const candidate = transfer.mock.calls[0]?.[0];
    expect(applied.body).toMatchObject({
      outcome: { kind: "applied", releaseId: candidate },
      status: { isDirty: false },
      remoteStatus: { state: "running", activeReleaseId: candidate, pid: 99, verifiedReleaseId: candidate },
    });
    const saved = await store.getLastApplied();
    expect(saved).toMatchObject({ applyId: candidate, remoteStatus: applied.body.remoteStatus });
    expect(JSON.parse((await readFile(paths.applyHistoryFile, "utf8")).trim())).toEqual(saved);
    expect(stage).toHaveBeenCalledTimes(2);
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledExactlyOnceWith(candidate);
    expect(run).toHaveBeenCalledTimes(5);
    expect(run.mock.calls.at(-1)).toEqual([
      "ssh", ["rasp", "/home/pi/show-player/active/run-show.sh", "status"], { timeoutMs: 5_000 },
    ]);
  });

  it.each([
    ["previous release", () => "state=running release=apply-1 pid=123", "running", "apply-1"],
    ["different release", () => "state=running release=other pid=123", "running", "other"],
    ["relinked candidate with stale MainPID", (release: string) => "state=running release=" + release + " pid=123", "running", null],
    ["candidate link with other verified release", (release: string) => "state=running release=" + release + " pid=123 verified=other", "running", null],
    ["stopped candidate", (release: string) => "state=stopped release=" + release + " pid=", "stopped", null],
    ["invalid candidate PID", (release: string) => "state=running release=" + release + " pid=0", "unknown", null],
    ["conflicting status", (release: string) => "state=stopped release=other pid=\nstate=running release=" + release + " pid=123", "unknown", null],
    ["unavailable probe", () => { throw new Error("synthetic status disconnect"); }, "unknown", null],
  ] as const)("leaves activation unverified for %s and does not replay", async (_label, status, state, otherRelease) => {
    const { app, previous, paths, run, stage, transfer, activate, observe } = await fixture();
    const record = await readFile(paths.lastAppliedFile, "utf8");
    activate.mockRejectedValueOnce(new Error("synthetic SSH disconnect"));
    observe.mockImplementationOnce(async (release) => status(release));
    const failed = await request(app).post("/api/show/apply").expect(500);
    const candidate = transfer.mock.calls[0]?.[0];
    expect(failed.body).toMatchObject({
      outcome: { kind: "unverified", releaseId: candidate },
      status: { applyInProgress: false, isDirty: true, lastApplied: previous },
      remoteStatus: { state, activeReleaseId: state === "unknown" ? null : otherRelease ?? candidate },
    });
    expect(failed.body.remoteStatus).not.toHaveProperty("verifiedReleaseId");
    expect(observe).toHaveBeenCalledExactlyOnceWith(candidate);
    const later = await request(app).get("/api/status").expect(200);
    expect(later.body).toMatchObject({ lastApplied: previous, remoteStatus: { state: "running", activeReleaseId: candidate } });
    expect(later.body).not.toHaveProperty("outcome");
    expect(run).toHaveBeenCalledTimes(6);
    expect(stage).toHaveBeenCalledTimes(2);
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(activate).toHaveBeenCalledTimes(1);
    await expect(readFile(paths.lastAppliedFile, "utf8")).resolves.toBe(record);
    await expect(readFile(paths.applyHistoryFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps fresh observation separate from verification even if local status cannot be read", async () => {
    const { app, store, previous, observe, activate, transfer } = await fixture();
    observe.mockResolvedValueOnce("state=stopped release=" + previous.applyId + " pid=");
    vi.spyOn(store, "getLastApplied").mockRejectedValueOnce(new Error("synthetic status read failure"));
    const applied = await request(app).post("/api/show/apply").expect(200);
    const candidate = transfer.mock.calls[0]?.[0];
    expect(applied.body).toMatchObject({
      outcome: { kind: "applied", releaseId: candidate },
      status: null,
      remoteStatus: { state: "stopped", activeReleaseId: previous.applyId },
    });
    await expect(store.getLastApplied()).resolves.toMatchObject({ applyId: candidate, remoteStatus: { state: "running", activeReleaseId: candidate } });
    expect(activate).toHaveBeenCalledTimes(1);
  });

  it.each(["record", "history"] as const)("reports local %s failure after verification without retrying", async (step) => {
    const { app, previous, store, paths, transfer, activate } = await fixture();
    if (step === "record") {
      vi.spyOn(store, "saveLastApplied").mockRejectedValueOnce(new Error("synthetic record failure"));
    } else {
      await mkdir(paths.applyHistoryFile);
    }
    const failed = await request(app).post("/api/show/apply").expect(500);
    const candidate = transfer.mock.calls[0]?.[0];
    const saved = step === "record" ? previous : { applyId: candidate };
    expect(failed.body).toMatchObject({
      outcome: { kind: "local-record-failed", step, releaseId: candidate },
      status: { applyInProgress: false, isDirty: step === "record", lastApplied: saved },
      remoteStatus: { state: "running", activeReleaseId: candidate, pid: 99 },
    });
    await expect(store.getLastApplied()).resolves.toMatchObject(saved);
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(activate).toHaveBeenCalledTimes(1);
  });
});
