import { afterEach, describe, expect, it, vi } from "vitest";
import { createYoutubeMusicClient } from "../server/src/services/youtube-music-client";

// Exercise the installed library's real transport and parser, not mocked client methods.
function musicItem(kind: "song" | "video", videoId = "GF3wagWwHjM", title = "Teardrop", duration: string | null = "5:30") {
  const watchEndpoint = { videoId, watchEndpointMusicSupportedConfigs: {
    watchEndpointMusicConfig: { musicVideoType: kind === "song" ? "MUSIC_VIDEO_TYPE_ATV" : "MUSIC_VIDEO_TYPE_OMV" },
  } };
  const run = (text: string, browseId: string) => ({ text, navigationEndpoint: { browseEndpoint: { browseId } } });
  return { musicResponsiveListItemRenderer: {
    // Deliberately omit playlistItemData: video IDs may exist only on the endpoint.
    navigationEndpoint: { watchEndpoint },
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: title, navigationEndpoint: { watchEndpoint } }] } } },
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [
        run("Massive Attack", "UCArtist1"), { text: " & " }, run("Guest", "UCArtist2"), { text: " • " },
        ...(kind === "song" ? [run("Mezzanine", "MPRAlbum1")] : [{ text: "1M views" }]),
        ...(duration ? [{ text: " • " }, { text: duration }] : []),
      ] } } },
    ],
    thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url: "https://example.com/thumb.jpg", width: 120, height: 120 }] } } },
  } };
}

function searchResponse(items: ReturnType<typeof musicItem>[]) {
  return { contents: { tabbedSearchResultsRenderer: { tabs: [{ tabRenderer: {
    selected: true,
    content: { sectionListRenderer: { contents: [{ musicShelfRenderer: { title: { runs: [{ text: "Results" }] }, contents: items } }] } },
  } }] } } };
}

function suggestionsResponse() {
  return { contents: [{ searchSuggestionsSectionRenderer: { contents: ["tear drop", "teardrop", "", "teardrop"].map((text) => ({
    searchSuggestionRenderer: { suggestion: { runs: [{ text }] }, navigationEndpoint: { searchEndpoint: { query: text } } },
  })) } }] };
}

afterEach(() => vi.restoreAllMocks());

describe("YouTube Music transport migration", () => {
  it("has no startup fetch/player/account state and preserves songs, videos and suggestions", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(input).toBeInstanceOf(Request);
      const request = input as Request;
      expect(request.method).toBe("POST");
      expect(init?.credentials).toBe("omit");
      expect(init?.redirect).toBe("error");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(init?.headers);
      expect(headers.has("authorization")).toBe(false);
      expect(headers.has("cookie")).toBe(false);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      expect(body.context).toMatchObject({ client: { hl: "en", gl: "US", clientName: "WEB_REMIX" } });
      const url = new URL(request.url);
      if (url.pathname.endsWith("/music/get_search_suggestions")) {
        expect(body.input).toBe("tear");
        return Response.json(suggestionsResponse());
      }
      expect(url.pathname).toBe("/youtubei/v1/search");
      expect(body.query).toBe("massive attack");
      return Response.json(searchResponse([musicItem(bodies.length === 1 ? "song" : "video")]));
    });
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const client = await createYoutubeMusicClient(fetchMock);
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(client.search("massive attack", "song")).resolves.toEqual([{
      kind: "song", videoId: "GF3wagWwHjM", title: "Teardrop", artists: ["Massive Attack", "Guest"], album: "Mezzanine",
      duration: "5:30", durationMs: 330000, thumbnails: ["https://example.com/thumb.jpg"],
    }]);
    await expect(client.search("massive attack", "video")).resolves.toMatchObject([{
      kind: "video", videoId: "GF3wagWwHjM", title: "Teardrop", artists: ["Massive Attack", "Guest"], album: null,
      duration: "5:30", durationMs: 330000,
    }]);
    await expect(client.suggestions("tear")).resolves.toEqual(["tear drop", "teardrop"]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(timeout).toHaveBeenCalledWith(8000);
    expect(bodies[0]?.params).toBeTypeOf("string");
    expect(bodies[0]?.params).not.toBe(bodies[1]?.params);
  });

  it("skips invalid/wrong-kind rows without losing valid results or inventing duration", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(searchResponse([
      musicItem("song", "bad-id"), musicItem("song", "GF3wagWwHjM", ""), musicItem("video"),
      musicItem("song", "GF3wagWwHjM", "Valid", null),
    ])));
    const client = await createYoutubeMusicClient(fetchMock);
    await expect(client.search("valid", "song")).resolves.toMatchObject([{
      kind: "song", title: "Valid", duration: null, durationMs: null,
    }]);
  });

  it("surfaces HTTP failure without retrying", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response("unavailable", { status: 503 }));
    const client = await createYoutubeMusicClient(fetchMock);
    await expect(client.search("unavailable", "song")).rejects.toThrow("503");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("passes the deadline signal through to an in-flight request", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    const client = await createYoutubeMusicClient(fetchMock);
    const pending = client.search("slow", "video");
    const result = expect(pending).rejects.toThrow("deadline");
    controller.abort(new Error("deadline"));
    await result;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
