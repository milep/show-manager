import { Innertube, YTNodes } from "youtubei.js";
import { youtubeSearchResultSchema, type YoutubeSearchResult } from "../../../shared/show-schema.js";

export type MusicSearchClient = {
  search(query: string, kind: "song" | "video"): Promise<YoutubeSearchResult[]>;
  suggestions(query: string): Promise<string[]>;
};

function normalizeItem(item: YTNodes.MusicResponsiveListItem, kind: "song" | "video"): YoutubeSearchResult[] {
  if (item.item_type !== kind) return [];
  const seconds = item.duration?.seconds;
  const durationMs = seconds !== undefined && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
  const rounded = durationMs === null ? null : Math.round(durationMs / 1000);
  const parsed = youtubeSearchResultSchema.safeParse({
    kind,
    videoId: item.id ?? item.endpoint?.payload.videoId,
    // Text.toString() invents "N/A" for empty upstream text.
    title: item.flex_columns[0]?.title.text,
    artists: (kind === "song" ? item.artists : item.authors)?.map((artist) => artist.name) ?? [],
    album: kind === "song" ? item.album?.name ?? null : null,
    duration: rounded === null ? null : `${Math.floor(rounded / 60)}:${(rounded % 60).toString().padStart(2, "0")}`,
    durationMs,
    thumbnails: item.thumbnails.map((thumbnail) => thumbnail.url),
  });
  return parsed.success ? [parsed.data] : [];
}

export async function createYoutubeMusicClient(fetchImpl: typeof fetch = fetch): Promise<MusicSearchClient> {
  const client = await Innertube.create({
    lang: "en",
    location: "US",
    // Search needs neither a player script/evaluator nor persistent account/session state.
    retrieve_player: false,
    generate_session_locally: true,
    retrieve_innertube_config: false,
    enable_session_cache: false,
    fetch: (input, init) => {
      const signals = [AbortSignal.timeout(8_000)];
      if (input instanceof Request) signals.push(input.signal);
      if (init?.signal) signals.push(init.signal);
      return fetchImpl(input, { ...init, credentials: "omit", redirect: "error", signal: AbortSignal.any(signals) });
    },
  });

  return {
    async search(query, kind) {
      const response = await client.music.search(query, { type: kind });
      return response.contents?.filterType(YTNodes.MusicShelf)
        .flatMap((shelf) => shelf.contents.flatMap((item) => normalizeItem(item, kind))) ?? [];
    },
    async suggestions(query) {
      const sections = await client.music.getSearchSuggestions(query);
      return [...new Set(sections.flatMap((section) => section.contents.filterType(YTNodes.SearchSuggestion)
        .map((item) => (item.suggestion.text ?? "").trim()).filter(Boolean)))];
    },
  };
}
