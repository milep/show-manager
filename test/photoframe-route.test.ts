import { rm } from "node:fs/promises";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, createAppServices, type AppServices } from "../server/src/app";
import { photoframeTimeSchema } from "../shared/show-schema";
import { makeConfig, makeTempPaths } from "./test-helpers";

describe("photoframe time route", () => {
  let services: AppServices;

  beforeEach(async () => {
    const paths = await makeTempPaths();
    services = createAppServices(makeConfig(paths.root), paths);
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    services.youtubeStore.close();
    await rm(services.paths.root, { recursive: true, force: true });
  });

  it("returns fresh host-local time and prevents caching without touching playback", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = new Date(2026, 9, 22, 13, 4, 5);
    vi.setSystemTime(now);
    const playback = vi.spyOn(services.adbYoutubeController, "getPlaybackStatus");
    const app = createApp(services);

    const first = await request(app).get("/api/photoframe/time");
    expect(first.status).toBe(200);
    expect(first.headers["cache-control"]).toBe("no-store");
    expect(photoframeTimeSchema.parse(first.body)).toEqual({
      now: now.toISOString(), time: "13:04:05", imageVersion: null,
    });

    vi.setSystemTime(new Date(now.getTime() + 1000));
    const second = await request(app).get("/api/photoframe/time");
    expect(second.body.time).toBe("13:04:06");
    expect(second.body.now).not.toBe(first.body.now);
    expect(playback).not.toHaveBeenCalled();
  });

  it("keeps public access restrictions, including valid QR sessions", async () => {
    const app = createApp(services);
    const blocked = await request(app).get("/api/photoframe/time").set("x-show-manager-access", "public");
    expect(blocked.status).toBe(401);
    vi.spyOn(services.authService, "isValidSession").mockResolvedValue(true);
    const session = await request(app).get("/api/photoframe/time").set("x-show-manager-access", "public");
    expect(session.status).toBe(403);
  });
});
