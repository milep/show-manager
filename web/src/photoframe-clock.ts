import type { PhotoframeTime } from "../../shared/show-schema";
import { fetchPhotoframeTime } from "./lib/api";

// One owner for the request, timeout and next poll; requests never overlap.
export function startPhotoframeClock(update: (time: PhotoframeTime | null) => void) {
  let stopped = false;
  let nextPoll: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  let requestTimeout: ReturnType<typeof setTimeout> | undefined;

  async function poll() {
    controller = new AbortController();
    requestTimeout = setTimeout(() => controller?.abort(), 5000);
    try {
      const time = await fetchPhotoframeTime(controller.signal);
      if (!stopped) update(time);
    } catch {
      if (!stopped) update(null);
    } finally {
      clearTimeout(requestTimeout);
      if (!stopped) nextPoll = setTimeout(() => void poll(), 1000);
    }
  }

  void poll();
  return () => {
    stopped = true;
    clearTimeout(nextPoll);
    clearTimeout(requestTimeout);
    controller?.abort();
  };
}
