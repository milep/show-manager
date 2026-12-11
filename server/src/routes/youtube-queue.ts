import { Router } from "express";
import { z } from "zod";
import { pippalotAddRequestSchema, youtubeConfirmedVideoInputSchema, youtubeVideoIdSchema, type YoutubeQueueSnapshot } from "../../../shared/show-schema.js";
import type { AppServices } from "../app.js";
import { parseYoutubeLink, YoutubeLinkError } from "../services/youtube-link.js";
import { PippalotPlaylistError } from "../services/youtube-store.js";

const playlistSchema = z.object({
  name: z.string().min(1),
});

const loadPlaylistSchema = z.object({
  playlistId: z.string().min(1),
  mode: z.enum(["append", "replace"]).default("append"),
});

const confirmedVideosImportRequestSchema = z.object({
  items: z.array(z.unknown()).min(1),
});

const addSearchResultSchema = z.object({
  url: z.string().min(1).optional(),
  videoId: youtubeVideoIdSchema.optional(),
  kind: z.enum(["song", "video"]).optional(),
  title: z.string().min(1).optional(),
  artists: z.array(z.string().min(1)).optional(),
  album: z.string().min(1).nullable().optional(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  thumbnails: z.array(z.string().url()).optional(),
}).refine((value) => value.url || value.videoId, "Expected url or videoId.");

function isTrusted(request: import("express").Request) {
  return request.header("x-show-manager-access") !== "public";
}

function requireTrusted(request: import("express").Request, response: import("express").Response): boolean {
  if (isTrusted(request)) return true;
  response.status(403).json({ error: "Trusted access required." });
  return false;
}

async function getPlaybackStatus(services: AppServices) {
  return services.youtubeQueueScheduler.getCachedPlaybackStatus() ?? services.adbYoutubeController.getPlaybackStatus();
}

async function buildSnapshot(services: AppServices): Promise<YoutubeQueueSnapshot> {
  const [playback] = await Promise.all([getPlaybackStatus(services)]);
  return {
    queue: services.youtubeStore.getQueue(),
    playback,
    scheduler: services.youtubeQueueScheduler.status(),
  };
}

function mediaInputFromUrl(url: string) {
  const parsed = parseYoutubeLink(url);
  return {
    sourceId: parsed.videoId,
    url: parsed.canonicalUrl,
  };
}

function mediaInputFromBody(body: z.infer<typeof addSearchResultSchema>) {
  if (body.url) {
    return mediaInputFromUrl(body.url);
  }
  const videoId = body.videoId;
  if (!videoId) {
    throw new YoutubeLinkError("Expected url or videoId.");
  }
  const firstArtist = body.artists?.[0] ?? null;
  return {
    sourceId: videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title: body.title ?? null,
    artist: body.kind === "song" ? firstArtist : null,
    album: body.kind === "song" ? body.album ?? null : null,
    channel: body.kind === "video" ? firstArtist : null,
    durationMs: body.durationMs ?? null,
    thumbnailUrl: body.thumbnails?.[0] ?? null,
    kind: body.kind === "song" ? "music" as const : body.kind === "video" ? "video" as const : "unknown" as const,
  };
}

function handleYoutubeInputError(error: unknown, response: import("express").Response, next: import("express").NextFunction) {
  if (error instanceof z.ZodError || error instanceof YoutubeLinkError) {
    response.status(400).json({ error: error instanceof Error ? error.message : "Invalid YouTube queue item." });
    return;
  }
  next(error);
}

export function createYoutubeQueueRouter(services: AppServices) {
  const router = Router();

  router.get("/api/youtube-queue", async (_request, response, next) => {
    try {
      response.json(await buildSnapshot(services));
    } catch (error) {
      next(error);
    }
  });

  router.post("/api/youtube-queue/items", async (request, response, next) => {
    try {
      const body = addSearchResultSchema.parse(request.body);
      const input = await services.youtubeTitleService.prepare(mediaInputFromBody(body));
      await services.youtubeQueueScheduler.addToQueue(input, "end");
      response.status(201).json(await buildSnapshot(services));
    } catch (error) {
      handleYoutubeInputError(error, response, next);
    }
  });

  router.post("/api/youtube-queue/items/next", async (request, response, next) => {
    try {
      const body = addSearchResultSchema.parse(request.body);
      const input = await services.youtubeTitleService.prepare(mediaInputFromBody(body));
      await services.youtubeQueueScheduler.addToQueue(input, "next");
      response.status(201).json(await buildSnapshot(services));
    } catch (error) {
      handleYoutubeInputError(error, response, next);
    }
  });

  router.delete("/api/youtube-queue/items/:id", async (request, response, next) => {
    try {
      await services.youtubeQueueScheduler.removeQueueItem(request.params.id);
      response.json(await buildSnapshot(services));
    } catch (error) {
      next(error);
    }
  });

  router.post("/api/youtube-queue/items/:id/move", async (request, response, next) => {
    try {
      const body = z.object({ direction: z.enum(["up", "down"]) }).parse(request.body);
      await services.youtubeQueueScheduler.moveQueueItem(request.params.id, body.direction);
      response.json(await buildSnapshot(services));
    } catch (error) {
      handleYoutubeInputError(error, response, next);
    }
  });

  router.post("/api/youtube-playback/pause", async (_request, response, next) => {
    try {
      await services.youtubeQueueScheduler.control("pause");
      response.json(await buildSnapshot(services));
    } catch (error) {
      next(error);
    }
  });

  router.post("/api/youtube-playback/play", async (_request, response, next) => {
    try {
      await services.youtubeQueueScheduler.control("play");
      response.json(await buildSnapshot(services));
    } catch (error) {
      next(error);
    }
  });

  router.post("/api/youtube-queue/skip", async (_request, response, next) => {
    try {
      await services.youtubeQueueScheduler.control("next");
      response.json(await buildSnapshot(services));
    } catch (error) {
      next(error);
    }
  });

  router.post("/api/youtube-queue/shuffle-rest", async (_request, response, next) => {
    try {
      await services.youtubeQueueScheduler.shuffleRest();
      response.json(await buildSnapshot(services));
    } catch (error) {
      next(error);
    }
  });

  router.post("/api/youtube-queue/clear", async (request, response, next) => {
    try {
      if (!requireTrusted(request, response)) return;
      await services.youtubeQueueScheduler.clearQueue();
      response.json(await buildSnapshot(services));
    } catch (error) {
      next(error);
    }
  });

  router.post("/api/youtube-queue/play", async (_request, response, next) => {
    try {
      await services.youtubeQueueScheduler.tick();
      response.json(await buildSnapshot(services));
    } catch (error) {
      next(error);
    }
  });

  router.get("/api/youtube/search-suggestions", async (request, response, next) => {
    try {
      const query = z.string().trim().min(1).parse(request.query.q);
      response.json(await services.youtubeSearchService.suggestions(query));
    } catch (error) {
      if (error instanceof z.ZodError) {
        response.status(400).json({ error: "Search query is required." });
        return;
      }
      next(error);
    }
  });

  router.get("/api/youtube/search", async (request, response, next) => {
    try {
      const query = z.string().trim().min(1).parse(request.query.q);
      const searchResponse = await services.youtubeSearchService.search(query);
      if (!searchResponse.results.length && searchResponse.warnings.length) {
        response.status(502).json(searchResponse);
        return;
      }
      response.json(searchResponse);
    } catch (error) {
      if (error instanceof z.ZodError) {
        response.status(400).json({ error: "Search query is required." });
        return;
      }
      next(error);
    }
  });

  router.post("/api/youtube/confirmed-videos/import", async (request, response, next) => {
    try {
      if (!requireTrusted(request, response)) return;
      const body = confirmedVideosImportRequestSchema.parse(request.body);
      const items = body.items.flatMap((item) => {
        const parsed = youtubeConfirmedVideoInputSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      });
      const prepared = [];
      const seen = new Set<string>();
      for (const item of items) {
        if (seen.has(item.videoId) || services.youtubeStore.hasConfirmedVideo(item.videoId)) {
          prepared.push(item);
          continue;
        }
        seen.add(item.videoId);
        const media = await services.youtubeTitleService.prepare({
          sourceId: item.videoId, url: `https://www.youtube.com/watch?v=${item.videoId}`, title: item.title ?? null, kind: "video",
        }, { confirmedSource: true });
        prepared.push({ ...item, title: item.title ?? media.title ?? undefined, displayTitle: media.displayTitle });
      }
      const result = services.youtubeStore.importConfirmedVideos(prepared);
      response.status(201).json({ ...result, invalid: body.items.length - items.length });
    } catch (error) {
      if (error instanceof z.ZodError) {
        response.status(400).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.get("/api/youtube/playlists", (request, response) => {
    if (!requireTrusted(request, response)) return;
    response.json({ items: services.youtubeStore.listPlaylists() });
  });

  router.post("/api/youtube/playlists", (request, response, next) => {
    try {
      if (!requireTrusted(request, response)) return;
      const body = playlistSchema.parse(request.body);
      response.status(201).json({ playlist: services.youtubeStore.createPlaylist(body.name) });
    } catch (error) {
      if (error instanceof z.ZodError) {
        response.status(400).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.delete("/api/youtube/playlists/:id", (request, response) => {
    if (!requireTrusted(request, response)) return;
    services.youtubeStore.deletePlaylist(request.params.id);
    response.status(204).send();
  });

  router.get("/api/youtube/playlists/pippalot/items", (request, response, next) => {
    try {
      if (!requireTrusted(request, response)) return;
      response.set("Cache-Control", "no-store").json(services.youtubeStore.listPippalotItems());
    } catch (error) {
      if (error instanceof PippalotPlaylistError) {
        response.status(409).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.delete("/api/youtube/playlists/pippalot/items/:videoId", (request, response, next) => {
    try {
      if (!requireTrusted(request, response)) return;
      const videoId = youtubeVideoIdSchema.parse(request.params.videoId);
      if (!services.youtubeStore.removeFromPippalot(videoId)) {
        response.status(404).json({ error: "This video is not saved in Pippalot." });
        return;
      }
      response.status(204).send();
    } catch (error) {
      handleYoutubeInputError(error, response, next);
    }
  });

  router.post("/api/youtube/playlists/pippalot/items", async (request, response, next) => {
    try {
      if (!requireTrusted(request, response)) return;
      const body = pippalotAddRequestSchema.parse(request.body);
      const parsed = parseYoutubeLink(body.url);
      services.youtubeStore.requirePippalotAddAllowed(parsed.videoId);
      const { media, requiresArtistSong } = await services.youtubeTitleService.prepareMetadata({
        sourceId: parsed.videoId,
        url: parsed.canonicalUrl,
        kind: "video",
      });
      const result = services.youtubeStore.addToPippalot(media, requiresArtistSong);
      response.status(result.outcome === "added" ? 201 : 200).json(result);
    } catch (error) {
      if (error instanceof PippalotPlaylistError) {
        response.status(409).json({ error: error.message });
        return;
      }
      handleYoutubeInputError(error, response, next);
    }
  });

  router.post("/api/youtube-queue/pippalot", async (request, response, next) => {
    try {
      if (!requireTrusted(request, response)) return;
      const result = await services.youtubeQueueScheduler.loadPippalot();
      response.json(result);
    } catch (error) {
      if (error instanceof PippalotPlaylistError) {
        response.status(409).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.post("/api/youtube-queue/radio", async (request, response, next) => {
    try {
      if (!requireTrusted(request, response)) return;
      const result = await services.youtubeQueueScheduler.loadRadio();
      response.json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post("/api/youtube-queue/load-playlist", async (request, response, next) => {
    try {
      if (!requireTrusted(request, response)) return;
      const body = loadPlaylistSchema.parse(request.body);
      await services.youtubeQueueScheduler.loadPlaylist(body.playlistId, body.mode);
      response.json(await buildSnapshot(services));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
