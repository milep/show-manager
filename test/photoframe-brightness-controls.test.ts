import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PhotoframeBrightnessState } from "../web/src/photoframe-brightness";
import type { ImageState } from "../web/src/photoframe-image";

const native = vi.hoisted(() => ({
  render: undefined as ((state: PhotoframeBrightnessState) => void) | undefined,
  setBrightness: vi.fn(),
  stop: vi.fn(),
  start: vi.fn(),
  startClock: vi.fn(),
  stopClock: vi.fn(),
  startImage: vi.fn(),
  renderImage: undefined as ((state: ImageState) => void) | undefined,
  stopImage: vi.fn(),
}));
vi.mock("../web/src/photoframe-brightness", () => ({
  startPhotoframeBrightness: (_bridge: unknown, render: (state: PhotoframeBrightnessState) => void) => {
    native.start();
    native.render = render;
    return { setBrightness: native.setBrightness, stop: native.stop };
  },
}));
vi.mock("../web/src/photoframe-clock", () => ({ startPhotoframeClock: () => { native.startClock(); return native.stopClock; } }));

vi.mock("../web/src/photoframe-image", () => ({ startPhotoframeImage: (render: (state: ImageState) => void) => { native.renderImage = render; native.startImage(); return native.stopImage; } }));

class ElementFixture extends EventTarget {
  disabled = true;
  value = "70";
  textContent = "";
  hidden = false;
  complete = false;
  naturalWidth = 0;
  private source = "http://frame.test/assets/bundled.png";
  srcWrites = 0;
  get src() { return this.source; }
  set src(value: string) { this.source = value; this.srcWrites++; }
  attributes = new Map<string, string>();
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
}

beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });
afterEach(() => { vi.unstubAllGlobals(); });

async function mount(hash = "#demo", brokenImage = false) {
  const selectors = ["#host-time", "#clock-status", "#brightness", "#brightness-value", "#brightness-status", "#frame-image", "#frame-demo", "#frame-picture", "#image-error"];
  const elements = new Map(selectors.map((selector) => [selector, new ElementFixture()]));
  const window = new EventTarget();
  const location = { hash, href: "http://frame.test/photoframe/" };
  elements.get("#image-error")!.hidden = true;
  elements.get("#frame-picture")!.complete = brokenImage;
  Object.assign(window, { top: window, location });
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", { querySelector: (selector: string) => elements.get(selector) });
  await import("../web/src/photoframe");
  return { slider: elements.get("#brightness")!, window, location, elements };
}

function keydown(target: EventTarget, key: string) {
  const event = Object.assign(new Event("keydown", { cancelable: true }), { key });
  target.dispatchEvent(event);
  return event;
}

describe("photoframe view selection", () => {
  it("shows only the image by default without starting clock or native traffic", async () => {
    const { elements, window } = await mount("");
    expect(elements.get("#frame-image")!.hidden).toBe(false);
    expect(elements.get("#frame-demo")!.hidden).toBe(true);
    expect(native.start).not.toHaveBeenCalled();
    expect(native.startClock).not.toHaveBeenCalled();
    expect(native.startImage).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("pageshow"));
    expect(native.startClock).not.toHaveBeenCalled();
  });

  it("starts demo only for #demo and disposes both controllers on return to image", async () => {
    const { elements, window, location } = await mount("");
    location.hash = "#demo";
    window.dispatchEvent(new Event("hashchange"));
    expect(elements.get("#frame-image")!.hidden).toBe(true);
    expect(elements.get("#frame-demo")!.hidden).toBe(false);
    expect(native.start).toHaveBeenCalledOnce();
    expect(native.startClock).toHaveBeenCalledOnce();
    expect(native.stopImage).toHaveBeenCalledOnce();
    location.hash = "";
    window.dispatchEvent(new Event("hashchange"));
    expect(native.stop).toHaveBeenCalledOnce();
    expect(native.stopClock).toHaveBeenCalledOnce();
    expect(elements.get("#frame-image")!.hidden).toBe(false);
    expect(elements.get("#frame-demo")!.hidden).toBe(true);
    window.dispatchEvent(new Event("pagehide"));
  });

  it("shows only the last image during offline reads and resumes image updates", async () => {
    const { elements } = await mount("");
    const picture = elements.get("#frame-picture")!;
    const error = elements.get("#image-error")!;
    native.renderImage!({ status: "ready", version: null });
    expect(picture.srcWrites).toBe(0);
    const version = "a".repeat(64);
    native.renderImage!({ status: "ready", version });
    expect(picture.src).toBe(`http://frame.test/assets/photoframe-current-${version}.png`);
    native.renderImage!({ status: "ready", version });
    expect(picture.srcWrites).toBe(1);
    picture.dispatchEvent(new Event("load"));
    native.renderImage!({ status: "offline" });
    expect(picture.hidden).toBe(false);
    expect(error.hidden).toBe(true);
    expect(picture.srcWrites).toBe(1);
    const nextVersion = "b".repeat(64);
    native.renderImage!({ status: "ready", version: nextVersion });
    expect(picture.src).toBe(`http://frame.test/assets/photoframe-current-${nextVersion}.png`);
    expect(picture.srcWrites).toBe(2);
  });

  it("keeps failed image loading visible, including errors before scripts initialized", async () => {
    const { elements } = await mount("", true);
    const picture = elements.get("#frame-picture")!;
    const error = elements.get("#image-error")!;
    expect(picture.hidden).toBe(true);
    expect(error.hidden).toBe(false);
    picture.dispatchEvent(new Event("load"));
    expect(picture.hidden).toBe(false);
    expect(error.hidden).toBe(true);
    picture.dispatchEvent(new Event("error"));
    expect(picture.hidden).toBe(true);
    expect(error.hidden).toBe(false);
  });
});

describe("photoframe brightness controls", () => {
  it("keeps the range focusable while awaiting an acknowledgement and prevents overlapping edits", async () => {
    const { slider, window } = await mount();
    native.render!({ status: "ready", percent: 70 });
    expect(slider.disabled).toBe(false);
    slider.value = "69";
    slider.dispatchEvent(new Event("change"));
    expect(native.setBrightness).toHaveBeenCalledExactlyOnceWith(69);

    native.render!({ status: "applying", percent: 69 });
    // Regression: setting disabled=true here blurs a focused real-browser range.
    expect(slider.disabled).toBe(false);
    expect(slider.attributes.get("aria-disabled")).toBe("true");
    expect(slider.attributes.get("aria-busy")).toBe("true");
    expect(keydown(slider, "ArrowLeft").defaultPrevented).toBe(true);
    expect(keydown(slider, "Tab").defaultPrevented).toBe(false);
    const pointer = new Event("pointerdown", { cancelable: true });
    slider.dispatchEvent(pointer);
    expect(pointer.defaultPrevented).toBe(true);
    slider.value = "68";
    slider.dispatchEvent(new Event("input"));
    expect(slider.value).toBe("69");
    slider.dispatchEvent(new Event("change"));
    expect(native.setBrightness).toHaveBeenCalledTimes(1);

    native.render!({ status: "ready", percent: 69 });
    expect(keydown(slider, "ArrowLeft").defaultPrevented).toBe(false);
    expect(slider.attributes.get("aria-disabled")).toBe("false");
    expect(slider.attributes.get("aria-busy")).toBe("false");
    slider.value = "68";
    slider.dispatchEvent(new Event("change"));
    expect(native.setBrightness).toHaveBeenLastCalledWith(68);
    expect(native.setBrightness).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event("pagehide"));
    expect(native.stop).toHaveBeenCalledOnce();
  });

  it("disables unavailable and failed controls instead of claiming native brightness works", async () => {
    const { slider } = await mount();
    for (const status of ["connecting", "unavailable", "failed"] as const) {
      native.render!({ status, percent: null });
      expect(slider.disabled).toBe(true);
      expect(slider.attributes.get("aria-disabled")).toBe("true");
    }
  });
});
