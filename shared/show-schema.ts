import { z } from "zod";

// Shared browser schemas must work under script-src 'self' without unsafe-eval.
z.config({ jitless: true });

export const mediaKindSchema = z.enum(["image", "video"]);

export const mediaAssetSchema = z.object({
  id: z.string().min(1),
  kind: mediaKindSchema,
  originalFilename: z.string().min(1),
  extension: z.string().min(1),
  mimeType: z.string().min(1),
  uploadedAt: z.string().datetime(),
  sourcePath: z.string().min(1),
  thumbnailPath: z.string().min(1),
  thumbnailUrl: z.string().min(1),
  durationSeconds: z.number().nonnegative().nullable(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
});

export const libraryStateSchema = z.object({
  items: z.array(mediaAssetSchema),
});

export const showSettingsSchema = z.object({
  imageDurationSeconds: z.number().int().min(1).max(3600),
  videoLoopCount: z.number().int().min(1).max(100),
});

export const playlistItemSchema = z.object({
  id: z.string().min(1),
  sourceMediaId: z.string().min(1),
});

export const draftShowSchema = z.object({
  playlist: z.array(playlistItemSchema),
  settings: showSettingsSchema,
});

export const remoteStatusSchema = z.object({
  state: z.enum(["unknown", "running", "stopped", "error"]),
  activeReleaseId: z.string().nullable(),
  verifiedReleaseId: z.string().optional(),
  sampledAt: z.string().datetime().optional(),
  pid: z.number().int().positive().nullable(),
  logPath: z.string().nullable(),
  checkedAt: z.string().datetime(),
  detail: z.string().nullable(),
});

export const lastAppliedSchema = z.object({
  applyId: z.string().min(1),
  draftHash: z.string().min(1),
  appliedAt: z.string().datetime(),
  remoteStatus: remoteStatusSchema,
  stderr: z.string().nullable(),
});

export const qrDisplayStatusSchema = z.object({
  active: z.boolean(),
  publicUrl: z.string().url().nullable(),
});

export const MAX_PHOTOFRAME_UPLOAD_BYTES = 10 * 1024 * 1024;
const photoframeImageVersionSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const photoframeImageUpdateSchema = z.object({ imageVersion: photoframeImageVersionSchema });

export const photoframeTimeSchema = z.object({
  imageVersion: photoframeImageVersionSchema.nullable(),
  now: z.string().datetime(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/),
});

export type PhotoframeTime = z.infer<typeof photoframeTimeSchema>;

export const photoframeBrightnessPercentSchema = z.number().int().min(10).max(100);
const photoframeBridgeEnvelope = {
  version: z.literal(1),
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
};

export const photoframeBrightnessRequestSchema = z.discriminatedUnion("type", [
  z.object({ ...photoframeBridgeEnvelope, type: z.literal("getBrightness") }).strict(),
  z.object({
    ...photoframeBridgeEnvelope,
    type: z.literal("setBrightness"),
    percent: photoframeBrightnessPercentSchema,
  }).strict(),
]);

export const photoframeBrightnessReplySchema = z.discriminatedUnion("type", [
  z.object({
    ...photoframeBridgeEnvelope,
    type: z.literal("brightness"),
    percent: photoframeBrightnessPercentSchema,
  }).strict(),
  z.object({ ...photoframeBridgeEnvelope, type: z.literal("error") }).strict(),
]);

export type PhotoframeBrightnessRequest = z.infer<typeof photoframeBrightnessRequestSchema>;

export const accessModeSchema = z.object({
  access: z.enum(["public", "trusted"]),
});

export const youtubeMediaKindSchema = z.enum(["video", "music", "unknown"]);

export const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/);

export const youtubeMediaItemSchema = z.object({
  id: z.string().min(1),
  source: z.literal("youtube"),
  sourceId: youtubeVideoIdSchema,
  url: z.string().url(),
  kind: youtubeMediaKindSchema,
  title: z.string().min(1).nullable(),
  displayTitle: z.string().min(1).nullable(),
  artist: z.string().min(1).nullable(),
  album: z.string().min(1).nullable(),
  channel: z.string().min(1).nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  thumbnailUrl: z.string().url().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const youtubePlaylistSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const youtubeSearchResultSchema = z.object({
  kind: z.enum(["song", "video"]),
  videoId: youtubeVideoIdSchema,
  title: z.string().min(1),
  artists: z.array(z.string().min(1)),
  album: z.string().min(1).nullable(),
  duration: z.string().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  thumbnails: z.array(z.string().url()),
  confirmed: z.boolean().optional(),
});

export const youtubeConfirmedVideoInputSchema = z.object({
  videoId: youtubeVideoIdSchema,
  title: z.string().min(1).optional(),
  channel: z.string().min(1).optional(),
  channelId: z.string().min(1).optional(),
  durationMs: z.number().int().nonnegative().optional(),
  thumbnailUrl: z.string().url().optional(),
  source: z.string().min(1).optional(),
  confidence: z.enum(["confirmed", "trusted-channel", "manual"]).optional(),
  notes: z.string().min(1).optional(),
});

export const youtubeConfirmedVideosImportResponseSchema = z.object({
  imported: z.number().int().nonnegative(),
  skippedExisting: z.number().int().nonnegative(),
  invalid: z.number().int().nonnegative(),
});

export const pippalotAddRequestSchema = z.object({
  url: z.string().trim().min(1),
});

export const pippalotAddResponseSchema = z.object({
  outcome: z.enum(["added", "duplicate"]),
  videoId: youtubeVideoIdSchema,
});

export const pippalotItemsResponseSchema = z.object({
  items: z.array(z.object({
    videoId: youtubeVideoIdSchema,
    title: z.string().min(1),
  })),
});

export const youtubeSearchResponseSchema = z.object({
  results: z.array(youtubeSearchResultSchema),
  warnings: z.array(z.string()),
});

export const youtubeSearchSuggestionsResponseSchema = z.object({
  suggestions: z.array(z.string().min(1)),
});

export const youtubeQueueItemSchema = z.object({
  id: z.string().min(1),
  mediaItemId: z.string().min(1),
  videoId: youtubeVideoIdSchema,
  url: z.string().url(),
  title: z.string().min(1).nullable(),
  displayTitle: z.string().min(1).nullable(),
  artist: z.string().min(1).nullable(),
  album: z.string().min(1).nullable(),
  channel: z.string().min(1).nullable(),
  subtitle: z.string().min(1).nullable(),
  addedAt: z.string().datetime(),
  startedAt: z.string().datetime().nullable(),
  completedAt: z.string().datetime().nullable(),
});

export const youtubeQueueStateSchema = z.object({
  items: z.array(youtubeQueueItemSchema),
  currentItemId: z.string().min(1).nullable(),
  updatedAt: z.string().datetime(),
});

export const youtubePlaybackStatusSchema = z.object({
  connected: z.boolean(),
  state: z.enum(["unknown", "idle", "playing", "paused", "buffering", "ended", "error"]),
  packageName: z.string().nullable(),
  videoId: z.string().nullable(),
  title: z.string().nullable(),
  subtitle: z.string().nullable(),
  album: z.string().nullable(),
  positionMs: z.number().int().nonnegative().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  checkedAt: z.string().datetime(),
  detail: z.string().nullable(),
});

export const youtubeSchedulerStatusSchema = z.object({
  enabled: z.boolean(),
  lastTickAt: z.string().datetime().nullable(),
  lastError: z.string().nullable(),
});

export const youtubeQueueSnapshotSchema = z.object({
  queue: youtubeQueueStateSchema,
  playback: youtubePlaybackStatusSchema,
  scheduler: youtubeSchedulerStatusSchema,
});

export const apiStatusSchema = z.object({
  draftHash: z.string().min(1),
  isDirty: z.boolean(),
  draft: draftShowSchema,
  lastApplied: lastAppliedSchema.nullable(),
  remoteStatus: remoteStatusSchema,
  applyInProgress: z.boolean(),
});

const applyOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("applied"), releaseId: z.string().min(1) }),
  z.object({ kind: z.literal("failed-before-activation"), step: z.enum(["build", "staging", "transfer"]) }),
  z.object({ kind: z.literal("unverified"), releaseId: z.string().min(1) }),
  z.object({ kind: z.literal("local-record-failed"), releaseId: z.string().min(1), step: z.enum(["record", "history"]) }),
]);

export const applyResponseSchema = z.union([
  z.object({
    outcome: applyOutcomeSchema,
    status: apiStatusSchema.omit({ remoteStatus: true }).nullable(),
    remoteStatus: remoteStatusSchema,
  }),
  z.object({ outcome: z.object({ kind: z.literal("busy") }) }),
]);

export type MediaAsset = z.infer<typeof mediaAssetSchema>;
export type LibraryState = z.infer<typeof libraryStateSchema>;
export type ShowSettings = z.infer<typeof showSettingsSchema>;
export type PlaylistItem = z.infer<typeof playlistItemSchema>;
export type DraftShow = z.infer<typeof draftShowSchema>;
export type RemoteStatus = z.infer<typeof remoteStatusSchema>;
export type LastApplied = z.infer<typeof lastAppliedSchema>;
export type QrDisplayStatus = z.infer<typeof qrDisplayStatusSchema>;
export type AccessMode = z.infer<typeof accessModeSchema>;
export type YoutubeMediaKind = z.infer<typeof youtubeMediaKindSchema>;
export type YoutubeMediaItem = z.infer<typeof youtubeMediaItemSchema>;
export type YoutubePlaylist = z.infer<typeof youtubePlaylistSchema>;
export type YoutubeSearchResult = z.infer<typeof youtubeSearchResultSchema>;
export type YoutubeConfirmedVideoInput = z.infer<typeof youtubeConfirmedVideoInputSchema>;
export type YoutubeConfirmedVideosImportResponse = z.infer<typeof youtubeConfirmedVideosImportResponseSchema>;
export type PippalotAddRequest = z.infer<typeof pippalotAddRequestSchema>;
export type PippalotAddResponse = z.infer<typeof pippalotAddResponseSchema>;
export type PippalotItemsResponse = z.infer<typeof pippalotItemsResponseSchema>;
export type YoutubeSearchResponse = z.infer<typeof youtubeSearchResponseSchema>;
export type YoutubeSearchSuggestionsResponse = z.infer<typeof youtubeSearchSuggestionsResponseSchema>;
export type YoutubeQueueItem = z.infer<typeof youtubeQueueItemSchema>;
export type YoutubeQueueState = z.infer<typeof youtubeQueueStateSchema>;
export type YoutubePlaybackStatus = z.infer<typeof youtubePlaybackStatusSchema>;
export type YoutubeSchedulerStatus = z.infer<typeof youtubeSchedulerStatusSchema>;
export type YoutubeQueueSnapshot = z.infer<typeof youtubeQueueSnapshotSchema>;
export type ApiStatus = z.infer<typeof apiStatusSchema>;
export type ApplyOutcome = z.infer<typeof applyOutcomeSchema>;
export type ApplyResponse = z.infer<typeof applyResponseSchema>;

export const defaultDraftShow: DraftShow = {
  playlist: [],
  settings: {
    imageDurationSeconds: 8,
    videoLoopCount: 2,
  },
};

export const displayActionSchema = z.enum(["off", "resume"]);
export const displayControlRequestSchema = z.object({ action: displayActionSchema }).strict();
const displayPowerSchema = z.enum(["on", "off", "unknown"]);
const displayDeviceSchema = z.object({
  desired: displayPowerSchema,
  observed: displayPowerSchema,
  error: z.string().min(1).nullable(),
}).strict();
export const displaysStatusSchema = z.object({
  version: z.literal(1),
  desired: z.enum(["off", "resumed", "unknown"]),
  frameSchedule: z.enum(["enabled", "held", "unknown"]),
  daytime: z.boolean().nullable(),
  checkedAt: z.string().datetime(),
  pi: displayDeviceSchema.extend({
    brightness: z.number().int().nonnegative().nullable(),
    actualBrightness: z.number().int().nonnegative().nullable(),
    restoreBrightness: z.number().int().positive().nullable(),
  }),
  frame: displayDeviceSchema,
  error: z.string().min(1).nullable(),
}).strict();
export type DisplayAction = z.infer<typeof displayActionSchema>;
export type DisplaysStatus = z.infer<typeof displaysStatusSchema>;
