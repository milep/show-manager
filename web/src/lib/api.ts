import type { AccessMode, ApiStatus, ApplyResponse, DraftShow, LibraryState, PippalotAddResponse, QrDisplayStatus, YoutubeQueueSnapshot, YoutubeSearchResponse, YoutubeSearchResult, YoutubeSearchSuggestionsResponse } from "../../../shared/show-schema";

import { apiStatusSchema, applyResponseSchema, displayControlRequestSchema, displaysStatusSchema, photoframeImageUpdateSchema, photoframeTimeSchema, pippalotItemsResponseSchema, type DisplayAction } from "../../../shared/show-schema";

export async function fetchPhotoframeTime(signal: AbortSignal) {
  return photoframeTimeSchema.parse(await expectJson<unknown>("/api/photoframe/time", {
    signal,
    cache: "no-store",
  }));
}

export async function replacePhotoframeImage(file: File) {
  const body = new FormData();
  body.append("file", file);
  return photoframeImageUpdateSchema.parse(await expectJson<unknown>("/api/photoframe/image", {
    method: "POST", body,
  }));
}

export type ShowManagerSnapshot = {
  library: LibraryState;
  show: { draft: DraftShow; draftHash: string; isDirty: boolean };
  status: ApiStatus;
  qrDisplay: QrDisplayStatus;
};

async function expectOk(input: RequestInfo, init?: RequestInit) {
  const response = await fetch(input, init);
  if (!response.ok) {
    let message = `Request failed: ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) {
        message = body.error;
      }
    } catch {
      // Ignore parse failure.
    }
    throw new Error(message);
  }
  return response;
}

async function expectJson<T>(input: RequestInfo, init?: RequestInit): Promise<T> {
  const response = await expectOk(input, init);
  try {
    return (await response.json()) as T;
  } catch {
    throw new Error("Expected JSON response from API.");
  }
}

async function fetchStatus() {
  return apiStatusSchema.parse(await expectJson<unknown>("/api/status", { cache: "no-store" }));
}

export function fetchAccessMode() {
  return expectJson<AccessMode>("/api/auth/access");
}

export function fetchLibrary() {
  return expectJson<LibraryState>("/api/library");
}

export function fetchShow() {
  return expectJson<{ draft: DraftShow; draftHash: string; isDirty: boolean }>("/api/show");
}

export function fetchQrDisplay() {
  return expectJson<QrDisplayStatus>("/api/auth/qr-display");
}

export async function fetchShowManagerSnapshot(): Promise<ShowManagerSnapshot> {
  const [library, show, status, qrDisplay] = await Promise.all([fetchLibrary(), fetchShow(), fetchStatus(), fetchQrDisplay()]);
  return { library, show, status, qrDisplay };
}

export function setQrDisplay(active: boolean) {
  return expectJson<QrDisplayStatus>("/api/auth/qr-display", {
    method: "PUT",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify({ active }),
  });
}

export function saveShow(draft: DraftShow) {
  return expectJson<{ draft: DraftShow; draftHash: string; isDirty: boolean }>("/api/show", {
    method: "PUT",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify(draft),
  });
}

export function uploadFile(file: File) {
  const formData = new FormData();
  formData.append("file", file);
  return expectJson<{ item: LibraryState["items"][number] }>("/api/library/upload", {
    method: "POST",
    body: formData,
  });
}

export type ApplyShowResult = ApplyResponse | { outcome: { kind: "response-unverified" } };

export async function applyShow(): Promise<ApplyShowResult> {
  try {
    const response = await fetch("/api/show/apply", { method: "POST" });
    const body: unknown = await response.json();
    const parsed = applyResponseSchema.safeParse(body);
    if (parsed.success) {
      const { kind } = parsed.data.outcome;
      const expectedStatus = kind === "applied" ? 200 : kind === "busy" ? 409 : 500;
      if (response.status === expectedStatus) return parsed.data;
    }
  } catch {
    // The server can finish the apply even if the browser loses the response.
  }
  return { outcome: { kind: "response-unverified" } };
}

export type ShowStatus = {
  local: Omit<ApiStatus, "remoteStatus"> | null;
  remote: ApiStatus["remoteStatus"] | null;
};

export function splitShowStatus({ remoteStatus, ...local }: ApiStatus): ShowStatus {
  return { local, remote: remoteStatus };
}

export function createShowStatusUpdates(initial: ShowStatus, publish: (status: ShowStatus) => void, setReadFailed: (failed: boolean) => void) {
  let current = initial;
  let issued = 0;
  let localFence = 0;

  function acceptLocal(read: number) {
    if (read <= localFence) return false;
    localFence = read;
    return true;
  }

  function update(next: ShowStatus, acceptLocalStatus: boolean) {
    const { remote } = next;
    const previous = current.remote;
    // Use Pi sample times, not SSH completion times, to order overlapping observations.
    // Legacy status and transport errors have no Pi sample. They follow the local fence.
    const timeDifference = remote?.sampledAt && previous?.sampledAt
      ? Date.parse(remote.sampledAt) - Date.parse(previous.sampledAt) : 0;
    const useRemote = remote && (!previous || timeDifference > 0 || (timeDifference === 0 && acceptLocalStatus));
    if (!acceptLocalStatus && !useRemote) return;
    current = { local: acceptLocalStatus ? next.local : current.local, remote: useRemote ? remote : previous };
    publish(current);
    if (acceptLocalStatus) setReadFailed(false);
  }

  return {
    async read() {
      const read = ++issued;
      let status: ApiStatus;
      try {
        status = await fetchStatus();
      } catch (error) {
        if (acceptLocal(read)) setReadFailed(true);
        throw error;
      }
      update(splitShowStatus(status), acceptLocal(read));
    },
    completeApply(result: ApplyShowResult) {
      // Keep older reads from replacing the local apply record or busy flag.
      localFence = ++issued;
      update("remoteStatus" in result
        ? { local: result.status, remote: result.remoteStatus }
        : { local: null, remote: null }, true);
    },
  };
}

export function toggleTvPower() {
  return expectJson<{ ok: true }>("/api/tv/power-toggle", {
    method: "POST",
  });
}

export function fetchYoutubeQueue() {
  return expectJson<YoutubeQueueSnapshot>("/api/youtube-queue");
}

export function searchYoutube(query: string) {
  return expectJson<YoutubeSearchResponse>(`/api/youtube/search?q=${encodeURIComponent(query)}`);
}

export function fetchYoutubeSearchSuggestions(query: string) {
  return expectJson<YoutubeSearchSuggestionsResponse>(`/api/youtube/search-suggestions?q=${encodeURIComponent(query)}`);
}

export function addYoutubeQueueItem(item: YoutubeSearchResult) {
  return expectJson<YoutubeQueueSnapshot>("/api/youtube-queue/items", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(item),
  });
}

export function addYoutubeQueueItemNext(item: YoutubeSearchResult) {
  return expectJson<YoutubeQueueSnapshot>("/api/youtube-queue/items/next", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(item),
  });
}

export function removeYoutubeQueueItem(id: string) {
  return expectJson<YoutubeQueueSnapshot>(`/api/youtube-queue/items/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function moveYoutubeQueueItem(id: string, direction: "up" | "down") {
  return expectJson<YoutubeQueueSnapshot>(`/api/youtube-queue/items/${encodeURIComponent(id)}/move`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ direction }),
  });
}

export function skipYoutubeQueue() {
  return expectJson<YoutubeQueueSnapshot>("/api/youtube-queue/skip", { method: "POST" });
}

export function pauseYoutubePlayback() {
  return expectJson<YoutubeQueueSnapshot>("/api/youtube-playback/pause", { method: "POST" });
}

export function playYoutubePlayback() {
  return expectJson<YoutubeQueueSnapshot>("/api/youtube-playback/play", { method: "POST" });
}

export function startYoutubeRadio() {
  return expectJson<{ queued: number }>("/api/youtube-queue/radio", { method: "POST" });
}

export async function fetchPippalotItems(signal: AbortSignal) {
  return pippalotItemsResponseSchema.parse(await expectJson<unknown>("/api/youtube/playlists/pippalot/items", {
    signal,
    cache: "no-store",
  }));
}

export async function removePippalotVideo(videoId: string) {
  const response = await expectOk(`/api/youtube/playlists/pippalot/items/${encodeURIComponent(videoId)}`, {
    method: "DELETE",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 204) throw new Error("Unexpected removal response.");
}

export function addToPippalot(url: string) {
  return expectJson<PippalotAddResponse>("/api/youtube/playlists/pippalot/items", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });
}

export function startPippalot() {
  return expectJson<{ queued: number }>("/api/youtube-queue/pippalot", { method: "POST" });
}

export function clearYoutubeQueue() {
  return expectJson<YoutubeQueueSnapshot>("/api/youtube-queue/clear", { method: "POST" });
}

export async function fetchDisplaysStatus(signal?: AbortSignal) {
  return displaysStatusSchema.parse(await expectJson<unknown>("/api/displays", {
    signal: signal ?? null, cache: "no-store",
  }));
}

export async function controlDisplays(action: DisplayAction) {
  return displaysStatusSchema.parse(await expectJson<unknown>("/api/displays", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(displayControlRequestSchema.parse({ action })),
  }));
}
