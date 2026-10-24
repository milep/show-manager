import { startPhotoframeClock } from "./photoframe-clock";
import { startPhotoframeImage } from "./photoframe-image";
import { startPhotoframeBrightness } from "./photoframe-brightness";
import "./photoframe.css";

const imageView = document.querySelector<HTMLElement>("#frame-image")!;
const demoView = document.querySelector<HTMLElement>("#frame-demo")!;
const picture = document.querySelector<HTMLImageElement>("#frame-picture")!;
const imageError = document.querySelector<HTMLElement>("#image-error")!;
const bundledPicture = picture.src;

let imageUpdatesOffline = false;
function renderImageStatus() {
  imageError.textContent = picture.hidden
    ? "Image could not be loaded. Reload the page to try again."
    : "Image updates unavailable — showing the last image.";
  imageError.hidden = !picture.hidden && !imageUpdatesOffline;
}
function imageFailed() {
  picture.hidden = true;
  renderImageStatus();
}
picture.addEventListener("error", imageFailed);
picture.addEventListener("load", () => {
  picture.hidden = false;
  renderImageStatus();
});
if (picture.complete && picture.naturalWidth === 0) imageFailed();

const clock = document.querySelector<HTMLTimeElement>("#host-time")!;
const status = document.querySelector<HTMLElement>("#clock-status")!;
const slider = document.querySelector<HTMLInputElement>("#brightness")!;
const brightnessValue = document.querySelector<HTMLOutputElement>("#brightness-value")!;
const brightnessStatus = document.querySelector<HTMLElement>("#brightness-status")!;
let brightness: ReturnType<typeof startPhotoframeBrightness> | undefined;
let stop: (() => void) | undefined;
let brightnessPending = false;
let pendingPercent = slider.value;

// Disabling a focused range drops keyboard focus. Keep it focusable while a
// write is pending, but block further edits until that write is acknowledged.
slider.addEventListener("keydown", (event) => {
  if (brightnessPending && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) {
    event.preventDefault();
  }
});
slider.addEventListener("pointerdown", (event) => {
  if (brightnessPending) event.preventDefault();
});
slider.addEventListener("input", () => {
  if (brightnessPending) {
    slider.value = pendingPercent;
    return;
  }
  brightnessValue.textContent = `${slider.value}%`;
});
slider.addEventListener("change", () => {
  if (brightnessPending) {
    slider.value = pendingPercent;
    return;
  }
  brightness?.setBrightness(Number(slider.value));
});

function start() {
  stop?.();
  brightness?.stop();
  const demo = window.location.hash === "#demo";
  imageView.hidden = demo;
  demoView.hidden = !demo;
  if (!demo) {
    stop = startPhotoframeImage((state) => {
      imageUpdatesOffline = state.status === "offline";
      renderImageStatus();
      if (state.status === "offline") return;
      const url = state.version
        ? new URL(`/assets/photoframe-current-${state.version}.png`, window.location.href).href
        : bundledPicture;
      if (picture.src !== url || (picture.complete && picture.naturalWidth === 0)) picture.src = url;
    });
    return;
  }
  // Native code must also reject iframe callers; this is only UI gating.
  brightness = startPhotoframeBrightness(window.top === window ? window.ShowManagerFrame : undefined, (state) => {
    brightnessPending = state.status === "applying";
    slider.disabled = state.status !== "ready" && !brightnessPending;
    slider.setAttribute("aria-disabled", String(state.status !== "ready"));
    slider.setAttribute("aria-busy", String(brightnessPending));
    if (state.percent !== null) slider.value = String(state.percent);
    pendingPercent = slider.value;
    brightnessValue.textContent = state.percent === null ? "—" : `${state.percent}%`;
    const messages = {
      unavailable: "Native brightness control unavailable",
      connecting: "Connecting to native brightness control…",
      ready: "Release the slider to apply brightness",
      applying: "Applying brightness…",
      failed: state.percent === null
        ? "Native brightness control unavailable — reload or use app settings"
        : "Native brightness control unavailable — last confirmed value shown; reload or use app settings",
    };
    brightnessStatus.textContent = messages[state.status];
  });
  status.textContent = "Connecting to host…";
  stop = startPhotoframeClock((time) => {
    if (time) {
      clock.textContent = time.time;
      clock.dateTime = time.now;
      status.textContent = "Updated from host";
    } else {
      status.textContent = "Disconnected — waiting for host; time may be out of date";
    }
  });
}

start();
window.addEventListener("hashchange", start);
window.addEventListener("pagehide", () => {
  stop?.();
  brightness?.stop();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) start();
});
