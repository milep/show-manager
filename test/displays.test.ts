import { rm } from "node:fs/promises";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, createAppServices, type AppServices } from "../server/src/app";
import { DisplayController } from "../server/src/services/display-controller";
import { displaysStatusSchema } from "../shared/show-schema";
import { makeConfig, makeTempPaths } from "./test-helpers";

function status() {
  return displaysStatusSchema.parse({
    version: 1, desired: "off", frameSchedule: "held", daytime: true,
    checkedAt: "2026-07-01T10:00:00Z",
    pi: { desired: "off", observed: "off", brightness: 0, actualBrightness: 0, restoreBrightness: 17, error: null },
    frame: { desired: "off", observed: "on", error: "Synthetic sleep verification failed" },
    error: null,
  });
}

describe("display SSH boundary", () => {
  it("targets the configured Pi and fixed installed helper, with bounded SSH and no player commands", async () => {
    const run = vi.fn().mockResolvedValue({ stdout: JSON.stringify(status()), stderr: "" });
    const controller = new DisplayController({ raspSshTarget: "test-pi" }, run);
    expect(await controller.control("off")).toEqual(status());
    await controller.control("resume");
    await controller.status();
    expect(run.mock.calls).toEqual(["off", "resume", "status"].map(action => [
      "ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "--", "test-pi",
        `/usr/bin/python3 -B /opt/photoframe-schedule/display-controls-v1.py ${action}`],
      { timeoutMs: 55000 },
    ]));
  });

  it.each(["transport timeout", "invalid JSON", "invalid schema"])(
    "reports unknown outcomes and never retries after %s", async (failure) => {
      const run = vi.fn();
      if (failure === "transport timeout") run.mockRejectedValue(new Error("synthetic ssh timeout"));
      else run.mockResolvedValue({ stdout: failure === "invalid JSON" ? "not JSON" : JSON.stringify({ ...status(), version: 2 }), stderr: "" });
      const result = await new DisplayController({ raspSshTarget: "test-pi" }, run).control("off");
      expect(run).toHaveBeenCalledTimes(1);
      expect(result.desired).toBe("unknown");
      expect(result.frameSchedule).toBe("unknown");
      expect(result.pi.observed).toBe("unknown");
      expect(result.frame.observed).toBe("unknown");
      expect(result.error).toBeTruthy();
      expect(result.pi.error).toBeTruthy();
      expect(result.frame.error).toBeTruthy();
    },
  );

  it("never executes the argument-ignoring legacy schedule when only the old Pi helper exists", async () => {
    const legacyReconcile = vi.fn();
    const run = vi.fn(async (_command: string, args: string[]) => {
      if (args.at(-1)?.startsWith("/usr/bin/python3 -B /opt/photoframe-schedule/photoframe-schedule.py ")) {
        legacyReconcile();
        return { stdout: "Helsinki day: woke/launched Show Manager", stderr: "" };
      }
      throw new Error("Versioned helper is not installed");
    });
    const controller = new DisplayController({ raspSshTarget: "old-pi" }, run);
    const results = [await controller.status(), await controller.control("off"), await controller.control("resume")];
    expect(results.every(result => result.desired === "unknown" && result.error !== null)).toBe(true);
    expect(legacyReconcile).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("rejects non-contract runtime action input before SSH", () => {
    const run = vi.fn();
    const controller = new DisplayController({ raspSshTarget: "test-pi" }, run);
    expect(() => controller.control(JSON.parse('"off; touch /tmp/forbidden"'))).toThrow();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("trusted display routes", () => {
  let services: AppServices;
  let run: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    const paths = await makeTempPaths();
    services = createAppServices(makeConfig(paths.root), paths);
    run = vi.fn().mockResolvedValue({ stdout: JSON.stringify(status()), stderr: "" });
    services.displayController = new DisplayController(services.config, run);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    services.youtubeStore.close();
    await rm(services.paths.root, { recursive: true, force: true });
  });
  function control() {
    return request(createApp(services)).post("/api/displays")
      .set("Host", "show.test").set("Origin", "http://show.test");
  }

  it("GET issues status only, does not call controls/playback, and prevents caching", async () => {
    const mutation = vi.spyOn(services.displayController, "control");
    const player = vi.spyOn(services.raspController, "status");
    const playback = vi.spyOn(services.adbYoutubeController, "getPlaybackStatus");
    const result = await request(createApp(services)).get("/api/displays");
    expect(result.status).toBe(200);
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(displaysStatusSchema.parse(result.body)).toEqual(status());
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[1].at(-1)).toMatch(/\.py status$/);
    expect(mutation).not.toHaveBeenCalled();
    expect(player).not.toHaveBeenCalled();
    expect(playback).not.toHaveBeenCalled();
  });

  it("returns visible per-device partial outcomes, not a both-success flag", async () => {
    const result = await control().send({ action: "off" });
    expect(result.status).toBe(200);
    expect(displaysStatusSchema.parse(result.body)).toEqual(status());
    expect(result.body.pi.observed).toBe("off");
    expect(result.body.frame.observed).toBe("on");
    expect(result.body.frame.error).toBeTruthy();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[1].at(-1)).toMatch(/\.py off$/);
  });

  it.each([{ action: "toggle" }, { action: "resume", extra: true }, {}, { action: 1 }])(
    "rejects invalid body %j without SSH", async (body) => {
      expect((await control().send(body)).status).toBe(400);
      expect(run).not.toHaveBeenCalled();
    },
  );

  it("rejects absent, null, foreign and cross-site origins, and non-JSON input", async () => {
    const app = createApp(services);
    expect((await request(app).post("/api/displays").send({ action: "off" })).status).toBe(403);
    for (const origin of ["null", "https://foreign.test", "https://show.test", "http://show.test:99"]) {
      expect((await control().set("Origin", origin).send({ action: "off" })).status).toBe(403);
    }
    expect((await control().set("Sec-Fetch-Site", "cross-site").send({ action: "off" })).status).toBe(403);
    expect((await control().type("form").send({ action: "off" })).status).toBe(400);
    expect(run).not.toHaveBeenCalled();
  });

  it("accepts the complete same origin using the trusted proxy scheme", async () => {
    const result = await control().set("X-Forwarded-Proto", "https").set("Origin", "https://show.test")
      .send({ action: "resume" });
    expect(result.status).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[1].at(-1)).toMatch(/\.py resume$/);
  });

  it("preserves public QR restrictions for GET and POST, including valid sessions", async () => {
    const app = createApp(services);
    for (const method of ["get", "post"] as const) {
      expect((await request(app)[method]("/api/displays").set("x-show-manager-access", "public")).status).toBe(401);
    }
    vi.spyOn(services.authService, "isValidSession").mockResolvedValue(true);
    for (const method of ["get", "post"] as const) {
      expect((await request(app)[method]("/api/displays").set("x-show-manager-access", "public")).status).toBe(403);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("missing helper and uncertain transport failures stay unknown without retries", async () => {
    run.mockRejectedValue(new Error("synthetic missing helper"));
    const result = await control().send({ action: "off" });
    expect(result.status).toBe(200);
    const parsed = displaysStatusSchema.parse(result.body);
    expect(parsed.desired).toBe("unknown");
    expect(parsed.pi.observed).toBe("unknown");
    expect(parsed.frame.observed).toBe("unknown");
    expect(parsed.error).toBeTruthy();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
