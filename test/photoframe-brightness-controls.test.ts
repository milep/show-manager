import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PhotoframeBrightnessState } from "../web/src/photoframe-brightness";

const native = vi.hoisted(() => ({
  render: undefined as ((state: PhotoframeBrightnessState) => void) | undefined,
  setBrightness: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("../web/src/photoframe-brightness", () => ({
  startPhotoframeBrightness: (_bridge: unknown, render: (state: PhotoframeBrightnessState) => void) => {
    native.render = render;
    return { setBrightness: native.setBrightness, stop: native.stop };
  },
}));
vi.mock("../web/src/photoframe-clock", () => ({ startPhotoframeClock: () => () => undefined }));

class ElementFixture extends EventTarget {
  disabled = true;
  value = "70";
  textContent = "";
  attributes = new Map<string, string>();
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
}

beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });
afterEach(() => { vi.unstubAllGlobals(); });

async function mount() {
  const selectors = ["#host-time", "#clock-status", "#brightness", "#brightness-value", "#brightness-status"];
  const elements = new Map(selectors.map((selector) => [selector, new ElementFixture()]));
  const window = new EventTarget();
  Object.assign(window, { top: window });
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", { querySelector: (selector: string) => elements.get(selector) });
  await import("../web/src/photoframe");
  return { slider: elements.get("#brightness")!, window };
}

function keydown(target: EventTarget, key: string) {
  const event = Object.assign(new Event("keydown", { cancelable: true }), { key });
  target.dispatchEvent(event);
  return event;
}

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
