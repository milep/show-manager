import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { StatusCard } from "../web/src/components/status-card";
import { applyShow, createShowStatusUpdates } from "../web/src/lib/api";
import { makeDraft, makeRemoteStatus } from "./test-helpers";

afterEach(() => vi.unstubAllGlobals());

const candidate = {
  ...makeRemoteStatus({ state: "running", activeReleaseId: "candidate", verifiedReleaseId: "candidate", pid: 99, checkedAt: "2026-01-01T10:02:00Z" }),
  sampledAt: "2026-01-01T10:01:00Z",
};
const applied = { outcome: { kind: "applied", releaseId: "candidate" }, status: null, remoteStatus: candidate };
const empty = { local: null, remote: null };
const local = { draftHash: "draft", draft: makeDraft(), isDirty: false, lastApplied: null, applyInProgress: false };

it.each(["before", "after"])("keeps the Apply result when an older GET arrives %s completion", async (arrival) => {
  const older = Promise.withResolvers<Response>();
  const applyReply = Promise.withResolvers<Response>();
  const newer = makeRemoteStatus({ state: "stopped", activeReleaseId: "candidate", checkedAt: "2026-01-01T10:02:00Z" });
  const fetch = vi.fn()
    .mockReturnValueOnce(applyReply.promise)
    .mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce(Response.json({ ...local, remoteStatus: newer }));
  vi.stubGlobal("fetch", fetch);
  const publish = vi.fn();
  const updates = createShowStatusUpdates(empty, publish, vi.fn());
  const applying = applyShow().then(updates.completeApply);
  const earlierRead = updates.read();
  // SSH reported the earlier sample after the Apply confirmation reached the host.
  const old = { ...makeRemoteStatus({ activeReleaseId: "old", checkedAt: "2026-01-01T10:04:00Z" }), sampledAt: "2026-01-01T10:00:00Z" };
  const deliverEarlier = () => older.resolve(Response.json({ ...local, remoteStatus: old }));

  if (arrival === "before") {
    deliverEarlier();
    await earlierRead;
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ remote: expect.objectContaining({ activeReleaseId: "old" }) }));
  }
  applyReply.resolve(Response.json(applied));
  await applying;
  if (arrival === "after") {
    deliverEarlier();
    await earlierRead;
    expect(publish).toHaveBeenCalledTimes(1);
  }
  expect(publish).toHaveBeenLastCalledWith({ local: null, remote: candidate });

  await updates.read();
  expect(publish).toHaveBeenLastCalledWith({ local, remote: newer });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/show/apply", "/api/status", "/api/status"]);
});

it.each(["before", "after"])("keeps a newer Pi observation from a GET that arrives %s the Apply reply", async (arrival) => {
  const reply = Promise.withResolvers<Response>();
  const check = Promise.withResolvers<Response>();
  const newer = {
    ...makeRemoteStatus({ state: "stopped", activeReleaseId: "candidate", checkedAt: "2026-01-01T10:02:00Z" }),
    sampledAt: "2026-01-01T10:01:30Z",
  };
  vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(reply.promise).mockReturnValueOnce(check.promise));
  const publish = vi.fn();
  const updates = createShowStatusUpdates(empty, publish, vi.fn());
  const applying = applyShow().then(updates.completeApply);
  const checking = updates.read();
  const deliverCheck = () => check.resolve(Response.json({ ...local, applyInProgress: true, remoteStatus: newer }));

  if (arrival === "before") {
    deliverCheck();
    await checking;
  }
  reply.resolve(Response.json(applied));
  await applying;
  if (arrival === "after") {
    deliverCheck();
    await checking;
  }
  expect(publish).toHaveBeenLastCalledWith({ local: null, remote: newer });
});

it("does not publish a malformed status response as an applied draft", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({})));
  const publish = vi.fn();
  const reportFailure = vi.fn();
  const updates = createShowStatusUpdates(empty, publish, reportFailure);
  await expect(updates.read()).rejects.toThrow();
  expect(publish).not.toHaveBeenCalled();
  expect(reportFailure).toHaveBeenCalledExactlyOnceWith(true);
});

it("does not mark the Apply result stale when an older GET fails after completion", async () => {
  const older = Promise.withResolvers<Response>();
  const fetch = vi.fn().mockReturnValueOnce(older.promise).mockResolvedValueOnce(Response.json(applied));
  vi.stubGlobal("fetch", fetch);
  const publish = vi.fn();
  const reportFailure = vi.fn();
  const updates = createShowStatusUpdates(empty, publish, reportFailure);
  const earlierRead = updates.read();
  await applyShow().then(updates.completeApply);
  older.resolve(Response.json({ error: "synthetic failure" }, { status: 500 }));
  await expect(earlierRead).rejects.toThrow("synthetic failure");
  expect(reportFailure).toHaveBeenCalledExactlyOnceWith(false);
  expect(publish).toHaveBeenCalledExactlyOnceWith({ local: null, remote: candidate });
});

it("does not show an Applied badge when local status is unavailable", () => {
  const html = renderToStaticMarkup(createElement(StatusCard, {
    status: { local: null, remote: candidate }, statusBusy: false, statusReadFailed: false, applyBusy: false, applyOutcome: null,
    saveState: "idle", saveError: null, qrDisplay: null, qrBusy: false, qrError: null,
    onCheckPiStatus: vi.fn(), onApply: vi.fn(), onToggleQrDisplay: vi.fn(),
  }));
  expect(html).toContain("Local status unavailable");
  expect(html).not.toContain(">Applied</");
  expect(html).toContain("Verified running release: candidate");
});
