import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { YoutubePlaybackStatus } from "../shared/show-schema";
import { YoutubeQueueScheduler } from "../server/src/services/youtube-queue-scheduler";
import { YoutubeStore } from "../server/src/services/youtube-store";
import { makeTempPaths as makeFixturePaths } from "./test-helpers";

const fixtures: Array<{ root: string; store: YoutubeStore }> = [];
const schedulers: YoutubeQueueScheduler[] = [];
async function makeStore(): Promise<YoutubeStore> {
  const paths = await makeFixturePaths();
  const store = new YoutubeStore(paths);
  fixtures.push({ root: paths.root, store });
  return store;
}
afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) await scheduler.stop();
  vi.useRealTimers();
  for (const fixture of fixtures.splice(0)) {
    fixture.store.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

function playback(overrides: Partial<YoutubePlaybackStatus> = {}): YoutubePlaybackStatus {
  return {
    connected: true,
    state: "idle",
    packageName: "com.google.android.youtube.tv",
    videoId: null,
    title: null,
    subtitle: null,
    album: null,
    positionMs: null,
    durationMs: null,
    checkedAt: new Date().toISOString(),
    detail: null,
    ...overrides,
  };
}

describe("YoutubeQueueScheduler", () => {
  it("serializes edits behind playback launch and rechecks pending targets", async () => {
    const store = await makeStore();
    const input = { sourceId: "GF3wagWwHjM", url: "https://www.youtube.com/watch?v=GF3wagWwHjM" };
    for (let index = 0; index < 3; index += 1) store.addToQueue(input);
    const [first, second, third] = store.getQueue().items;
    if (!first || !second || !third) throw new Error("Expected queue.");
    let releaseLaunch = () => {};
    const launch = new Promise<void>((resolve) => { releaseLaunch = resolve; });
    let launching = false;
    const scheduler = new YoutubeQueueScheduler(store, {
      getPlaybackStatus: async () => playback(),
      playVideo: async () => { launching = true; await launch; },
    } as never);
    schedulers.push(scheduler);
    const tick = scheduler.tick();
    const started: Promise<unknown>[] = [tick];
    try {
      await vi.waitFor(() => expect(launching).toBe(true));
      const protectedMove = scheduler.moveQueueItem(first.id, "down");
      const protectedRemove = scheduler.removeQueueItem(first.id);
      const swap = scheduler.moveQueueItem(third.id, "up");
      started.push(protectedMove, protectedRemove, swap);
      expect(store.getQueue().items).toEqual([first, second, third]);
      releaseLaunch();
      await Promise.all(started);
    } finally {
      releaseLaunch();
      await Promise.allSettled(started);
    }
    const queue = store.getQueue();
    expect(queue.currentItemId).toBe(first.id);
    expect(queue.items.map((item) => item.id)).toEqual([first.id, third.id, second.id]);
    expect(queue.items[0]?.startedAt).not.toBeNull();
    expect(queue.items.slice(1)).toEqual([third, second]);
  });

  it("starts first queued item", async () => {
    const store = await makeStore();
    store.addToQueue({ sourceId: "GF3wagWwHjM", url: "https://www.youtube.com/watch?v=GF3wagWwHjM" });
    const played: string[] = [];
    const scheduler = new YoutubeQueueScheduler(store, {
      getPlaybackStatus: async () => playback({ state: "idle" }),
      playVideo: async (videoId: string) => {
        played.push(videoId);
      },
    } as never);
    schedulers.push(scheduler);

    await scheduler.tick();

    const queue = store.getQueue();
    expect(queue.currentItemId).not.toBeNull();
    expect(queue.items[0]?.startedAt).not.toBeNull();
    expect(played).toEqual(["GF3wagWwHjM"]);
    expect(scheduler.getCachedPlaybackStatus()?.state).toBe("buffering");
    expect(scheduler.getCachedPlaybackStatus()?.videoId).toBe("GF3wagWwHjM");
  });

  it("does not mark item playing when ADB launch fails", async () => {
    const store = await makeStore();
    store.addToQueue({ sourceId: "GF3wagWwHjM", url: "https://www.youtube.com/watch?v=GF3wagWwHjM" });
    const scheduler = new YoutubeQueueScheduler(store, {
      getPlaybackStatus: async () => playback({ state: "idle" }),
      playVideo: async () => {
        throw new Error("adb failed");
      },
    } as never);
    schedulers.push(scheduler);

    await scheduler.tick();

    const queue = store.getQueue();
    expect(queue.currentItemId).toBeNull();
    expect(queue.items[0]?.videoId).toBe("GF3wagWwHjM");
    expect(scheduler.status().lastError).toBe("adb failed");
  });

  it("does not advance while manually paused after startup grace", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = new Date("2026-06-01T12:00:00Z").getTime();
    vi.setSystemTime(start);
    const store = await makeStore();
    store.addToQueue({ sourceId: "GF3wagWwHjM", url: "https://www.youtube.com/watch?v=GF3wagWwHjM" });
    store.addToQueue({ sourceId: "Kdg4DLAPC4A", url: "https://www.youtube.com/watch?v=Kdg4DLAPC4A" });
    const pending = store.firstPending();
    if (!pending) throw new Error("Expected pending item.");
    store.markPlaying(pending.id);
    const played: string[] = [];
    const scheduler = new YoutubeQueueScheduler(store, {
      getPlaybackStatus: async () => playback({ state: "idle" }),
      playVideo: async (videoId: string) => {
        played.push(videoId);
      },
    } as never);
    schedulers.push(scheduler);
    store.setAutomationPaused(true);
    vi.setSystemTime(start + 15_001);

    await scheduler.tick();

    const queue = store.getQueue();
    expect(queue.currentItemId).toBe(pending.id);
    expect(queue.items.map((item) => item.videoId)).toEqual(["GF3wagWwHjM", "Kdg4DLAPC4A"]);
    expect(played).toEqual([]);
    expect(store.listCompletedQueueItems()).toEqual([]);
  });

  it.each(["idle", "ended"] as const)("advances %s playback only at the 15-second startup grace boundary", async (state) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = new Date("2026-06-01T12:00:00Z").getTime();
    vi.setSystemTime(start);
    const store = await makeStore();
    store.addToQueue({ sourceId: "GF3wagWwHjM", url: "https://www.youtube.com/watch?v=GF3wagWwHjM" });
    store.addToQueue({ sourceId: "Kdg4DLAPC4A", url: "https://www.youtube.com/watch?v=Kdg4DLAPC4A" });
    const pending = store.firstPending();
    if (!pending) throw new Error("Expected pending item.");
    store.markPlaying(pending.id);
    const played: string[] = [];
    const scheduler = new YoutubeQueueScheduler(store, {
      getPlaybackStatus: async () => playback({ state }),
      playVideo: async (videoId: string) => {
        played.push(videoId);
      },
    } as never);
    schedulers.push(scheduler);

    vi.setSystemTime(start + 14_999);
    await scheduler.tick();
    expect(store.getQueue().currentItemId).toBe(pending.id);
    expect(store.getQueue().items.map((item) => item.videoId)).toEqual(["GF3wagWwHjM", "Kdg4DLAPC4A"]);
    expect(store.listCompletedQueueItems()).toEqual([]);
    expect(played).toEqual([]);

    vi.setSystemTime(start + 15_000);
    await scheduler.tick();
    const queue = store.getQueue();
    expect(queue.currentItemId).toBe(queue.items[0]?.id);
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]).toMatchObject({ videoId: "Kdg4DLAPC4A", startedAt: new Date(start + 15_000).toISOString() });
    expect(store.listCompletedQueueItems()).toEqual([
      expect.objectContaining({ id: pending.id, videoId: "GF3wagWwHjM", completedAt: new Date(start + 15_000).toISOString() }),
    ]);
    expect(played).toEqual(["Kdg4DLAPC4A"]);
  });
});
