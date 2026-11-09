import { describe, expect, it } from "vitest";
import { YoutubeSearchService, type ConfirmedVideoSearch, type YoutubeDataApiClient } from "../server/src/services/youtube-search-service";
import type { MusicSearchClient } from "../server/src/services/youtube-music-client";
import type { YoutubeSearchResult } from "../shared/show-schema";

function emptyClient(overrides: Partial<MusicSearchClient> = {}): () => Promise<MusicSearchClient> {
  return async () => ({ search: async () => [], suggestions: async () => [], ...overrides });
}

function video(title: string): YoutubeSearchResult {
  return { kind: "video", videoId: "Kdg4DLAPC4A", title, artists: ["Channel"], album: null,
    duration: null, durationMs: null, thumbnails: [] };
}

function dataApiClient(overrides: Partial<YoutubeDataApiClient> = {}): YoutubeDataApiClient {
  return { searchVideos: async () => [], ...overrides };
}

function confirmedVideoSearch(overrides: Partial<ConfirmedVideoSearch> = {}): ConfirmedVideoSearch {
  return { searchConfirmedVideos: () => [], ...overrides };
}

describe("YoutubeSearchService", () => {
  it("returns empty results when both branches succeed empty", async () => {
    const service = new YoutubeSearchService(emptyClient());
    await expect(service.search("nothing much")).resolves.toEqual({ results: [], warnings: [] });
  });

  it("returns partial results when one branch fails", async () => {
    const service = new YoutubeSearchService(emptyClient({
      search: async (_query, kind) => {
        if (kind === "song") throw new Error("songs failed");
        return [video("Video")];
      },
    }));
    const response = await service.search("massive attack");
    expect(response.results).toMatchObject([{ kind: "video", title: "Video" }]);
    expect(response.warnings[0]).toContain("song search failed");
  });

  it("uses YouTube Data API for videos", async () => {
    const service = new YoutubeSearchService(emptyClient({
      search: async (_query, kind) => {
        if (kind === "video") throw new Error("fallback should not run");
        return [];
      },
    }), dataApiClient({ searchVideos: async () => [video("Official video")] }));
    const response = await service.search("massive attack");
    expect(response.results).toMatchObject([{ kind: "video", title: "Official video" }]);
    expect(response.warnings).toEqual([]);
  });

  it("falls back to YouTube Music videos when YouTube Data API fails", async () => {
    const service = new YoutubeSearchService(emptyClient({
      search: async (_query, kind) => kind === "video" ? [video("Fallback video")] : [],
    }), dataApiClient({ searchVideos: async () => { throw new Error("quotaExceeded: quota exceeded"); } }));
    const response = await service.search("massive attack");
    expect(response.results).toMatchObject([{ kind: "video", title: "Fallback video" }]);
    expect(response.warnings).toHaveLength(1);
    expect(response.warnings[0]).toContain("quotaExceeded: quota exceeded");
  });

  it("returns Data API videos when YouTube Music initialization fails", async () => {
    const service = new YoutubeSearchService(async () => { throw new Error("init failed"); },
      dataApiClient({ searchVideos: async () => [video("Official video")] }));
    const response = await service.search("massive attack");
    expect(response.results).toMatchObject([{ kind: "video", title: "Official video" }]);
    expect(response.warnings).toHaveLength(1);
    expect(response.warnings[0]).toContain("init failed");
  });

  it("keeps external results when the synchronous confirmed lookup fails", async () => {
    const service = new YoutubeSearchService(emptyClient({
      search: async (_query, kind) => kind === "song" ? [{ ...video("Song"), videoId: "GF3wagWwHjM", kind: "song" }] : [],
    }), dataApiClient({ searchVideos: async () => [video("External video")] }),
    confirmedVideoSearch({ searchConfirmedVideos: () => { throw new Error("synthetic local lookup failure"); } }));

    const response = await service.search("fixture");
    expect(response.results.map((item) => item.kind)).toEqual(["video", "song"]);
    expect(response.warnings).toHaveLength(1);
    expect(response.warnings[0]).toContain("synthetic local lookup failure");
  });

  it("returns confirmed videos before external results", async () => {
    const service = new YoutubeSearchService(emptyClient(),
      dataApiClient({ searchVideos: async () => [video("External video")] }),
      confirmedVideoSearch({ searchConfirmedVideos: () => [{ ...video("Confirmed video"),
        videoId: "GF3wagWwHjM", artists: ["Trusted"], confirmed: true }] }));
    const response = await service.search("massive attack");
    expect(response.results.map((item) => item.title)).toEqual(["Confirmed video", "External video"]);
  });

  it("returns suggestions", async () => {
    const service = new YoutubeSearchService(emptyClient({ suggestions: async (query) => [`${query} one`, `${query} two`] }));
    await expect(service.suggestions("tear")).resolves.toEqual({ suggestions: ["tear one", "tear two"] });
  });

  it("shares lazy initialization and resets it after failure", async () => {
    let calls = 0;
    const client = await emptyClient()();
    const service = new YoutubeSearchService(async () => {
      calls += 1;
      if (calls === 1) throw new Error("init failed");
      return client;
    });
    expect(calls).toBe(0);
    const failed = await service.search("first");
    expect(failed.results).toEqual([]);
    expect(failed.warnings).toHaveLength(2);
    expect(failed.warnings.every((warning) => warning.includes("init failed"))).toBe(true);
    await expect(service.search("second")).resolves.toEqual({ results: [], warnings: [] });
    await service.suggestions("tear");
    expect(calls).toBe(2);
  });
});
