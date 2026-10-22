import {
  photoframeBrightnessPercentSchema,
  photoframeBrightnessReplySchema,
  type PhotoframeBrightnessRequest,
} from "../../shared/show-schema";

export type PhotoframeBridge = {
  postMessage(message: string): void;
  onmessage: ((event: { data: unknown }) => void) | null;
};

declare global {
  interface Window {
    ShowManagerFrame?: PhotoframeBridge;
  }
}

export type PhotoframeBrightnessState = {
  status: "unavailable" | "connecting" | "ready" | "applying" | "failed";
  percent: number | null;
};

// Keep IDs distinct across pagehide/pageshow reconnects in the same document.
let nextId = 0;

export function startPhotoframeBrightness(
  bridge: PhotoframeBridge | undefined,
  render: (state: PhotoframeBrightnessState) => void,
) {
  let stopped = false;
  let percent: number | null = null;
  let ready = false;
  let pending: { id: number; expectedPercent: number | null } | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  function fail() {
    ready = false;
    clearTimeout(timeout);
    pending = undefined;
    render({ status: "failed", percent });
  }

  function onMessage(event: { data: unknown }) {
    if (stopped || !pending || typeof event.data !== "string" || event.data.length > 512) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(event.data);
    } catch {
      return;
    }
    const reply = photoframeBrightnessReplySchema.safeParse(parsed);
    if (!reply.success || reply.data.id !== pending.id) return;
    if (reply.data.type === "error" ||
      (pending.expectedPercent !== null && reply.data.percent !== pending.expectedPercent)) {
      fail();
      return;
    }
    clearTimeout(timeout);
    pending = undefined;
    percent = reply.data.percent;
    ready = true;
    render({ status: "ready", percent });
  }

  function send(request: PhotoframeBrightnessRequest) {
    ready = false;
    pending = {
      id: request.id,
      expectedPercent: request.type === "setBrightness" ? request.percent : null,
    };
    timeout = setTimeout(fail, 3000);
    try {
      bridge!.postMessage(JSON.stringify(request));
      return true;
    } catch {
      fail();
      return false;
    }
  }

  let available = false;
  try {
    available = typeof bridge?.postMessage === "function";
    if (available) {
      bridge!.onmessage = onMessage;
      render({ status: "connecting", percent });
      send({ version: 1, id: ++nextId, type: "getBrightness" });
    } else {
      render({ status: "unavailable", percent });
    }
  } catch {
    fail();
  }

  return {
    setBrightness(value: number) {
      if (stopped || !ready || pending || percent === null ||
        !photoframeBrightnessPercentSchema.safeParse(value).success) return false;
      // A timeout is an uncertain write, not permission to automatically replay it.
      render({ status: "applying", percent: value });
      return send({ version: 1, id: ++nextId, type: "setBrightness", percent: value });
    },
    stop() {
      stopped = true;
      clearTimeout(timeout);
      pending = undefined;
      if (bridge?.onmessage === onMessage) bridge.onmessage = null;
    },
  };
}
