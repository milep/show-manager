import { fetchPhotoframeTime } from "./lib/api";

export type ImageState = { status: "ready"; version: string | null } | { status: "offline" };

// Only metadata is polled. Image bytes are requested when the version changes.
export function startPhotoframeImage(update: (state: ImageState) => void) {
  let stopped = false;
  let next: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;

  async function poll() {
    controller = new AbortController();
    deadline = setTimeout(() => controller?.abort(), 5000);
    try {
      const state = await fetchPhotoframeTime(controller.signal);
      if (!stopped) update({ status: "ready", version: state.imageVersion });
    } catch {
      if (!stopped) update({ status: "offline" });
    } finally {
      clearTimeout(deadline);
      if (!stopped) next = setTimeout(() => void poll(), 5000);
    }
  }

  void poll();
  return () => {
    stopped = true;
    clearTimeout(next);
    clearTimeout(deadline);
    controller?.abort();
  };
}
