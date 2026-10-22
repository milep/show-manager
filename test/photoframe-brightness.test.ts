import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  photoframeBrightnessRequestSchema,
  type PhotoframeBrightnessRequest,
} from "../shared/show-schema";
import { startPhotoframeBrightness, type PhotoframeBridge } from "../web/src/photoframe-brightness";

const stops: (() => void)[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

function setup() {
  const requests: PhotoframeBrightnessRequest[] = [];
  const bridge: PhotoframeBridge = {
    onmessage: null,
    postMessage: vi.fn((message: string) => {
      requests.push(photoframeBrightnessRequestSchema.parse(JSON.parse(message)));
    }),
  };
  const render = vi.fn();
  const controller = startPhotoframeBrightness(bridge, render);
  stops.push(controller.stop);
  function reply(percent: number, id = requests.at(-1)!.id) {
    bridge.onmessage?.({ data: JSON.stringify({ version: 1, type: "brightness", id, percent }) });
  }
  return { bridge, controller, render, requests, reply };
}

describe("photoframe brightness", () => {
  it("stays unavailable without a bridge and never schedules work", () => {
    const render = vi.fn();
    const controller = startPhotoframeBrightness(undefined, render);
    stops.push(controller.stop);
    expect(render).toHaveBeenCalledExactlyOnceWith({ status: "unavailable", percent: null });
    expect(controller.setBrightness(70)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("handshakes before enabling controls and only confirms acknowledged values", () => {
    const { requests, controller, render, reply } = setup();
    expect(requests[0]).toMatchObject({ version: 1, type: "getBrightness" });
    expect(render).toHaveBeenLastCalledWith({ status: "connecting", percent: null });
    expect(controller.setBrightness(40)).toBe(false);
    reply(70);
    expect(render).toHaveBeenLastCalledWith({ status: "ready", percent: 70 });
    expect(controller.setBrightness(40)).toBe(true);
    expect(render).toHaveBeenLastCalledWith({ status: "applying", percent: 40 });
    expect(requests[1]).toMatchObject({ version: 1, type: "setBrightness", percent: 40 });
    expect(requests[1]!.id).not.toBe(requests[0]!.id);
    expect(controller.setBrightness(50)).toBe(false);
    reply(40);
    expect(render).toHaveBeenLastCalledWith({ status: "ready", percent: 40 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects noninteger, nonfinite and out-of-range writes; accepts both boundaries", () => {
    const { requests, controller, reply } = setup();
    reply(70);
    for (const invalid of [0, 9, 101, -1, 50.5, NaN, Infinity]) {
      expect(controller.setBrightness(invalid)).toBe(false);
    }
    expect(requests).toHaveLength(1);
    expect(controller.setBrightness(10)).toBe(true);
    reply(10);
    expect(controller.setBrightness(100)).toBe(true);
    reply(100);
    expect(requests).toHaveLength(3);
    expect(photoframeBrightnessRequestSchema.safeParse({
      version: 1, id: 1, type: "setBrightness", percent: "70",
    }).success).toBe(false);
    expect(photoframeBrightnessRequestSchema.safeParse({
      version: 1, id: 1, type: "getBrightness", extra: true,
    }).success).toBe(false);
  });

  it("ignores malformed, oversized, unknown-version and unrelated replies until timeout", () => {
    const { bridge, requests, render, controller } = setup();
    const valid = { version: 1, type: "brightness", id: requests[0]!.id, percent: 70 };
    for (const data of [
      "{", "x".repeat(513), valid, JSON.stringify({ ...valid, id: valid.id + 99 }),
      JSON.stringify({ ...valid, percent: 101 }), JSON.stringify({ ...valid, percent: "70" }),
      JSON.stringify({ ...valid, version: 2 }), JSON.stringify({ ...valid, extra: true }),
    ]) bridge.onmessage?.({ data });
    expect(render).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3000);
    expect(render).toHaveBeenLastCalledWith({ status: "failed", percent: null });
    expect(controller.setBrightness(50)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not replay an uncertain write and retains the last confirmed value", () => {
    const { requests, controller, render, reply } = setup();
    reply(70);
    controller.setBrightness(20);
    vi.advanceTimersByTime(30000);
    expect(requests).toHaveLength(2);
    expect(render).toHaveBeenLastCalledWith({ status: "failed", percent: 70 });
    expect(controller.setBrightness(20)).toBe(false);
    reply(20);
    expect(render).toHaveBeenLastCalledWith({ status: "failed", percent: 70 });
  });

  it("treats mismatched acknowledgements or explicit native errors as failure", () => {
    const { requests, controller, render, reply } = setup();
    reply(70);
    controller.setBrightness(20);
    reply(30);
    expect(render).toHaveBeenLastCalledWith({ status: "failed", percent: 70 });
    expect(controller.setBrightness(50)).toBe(false);
    const second = setup();
    second.bridge.onmessage?.({
      data: JSON.stringify({ version: 1, type: "error", id: second.requests[0]!.id }),
    });
    expect(second.render).toHaveBeenLastCalledWith({ status: "failed", percent: null });
    expect(requests).toHaveLength(2);
  });

  it("handles a throwing native transport and does not schedule retries", () => {
    const render = vi.fn();
    const bridge: PhotoframeBridge = {
      onmessage: null, postMessage: () => { throw new Error("native disconnected"); },
    };
    const controller = startPhotoframeBrightness(bridge, render);
    stops.push(controller.stop);
    expect(render).toHaveBeenLastCalledWith({ status: "failed", percent: null });
    vi.advanceTimersByTime(30000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("disposes listener/deadline and rejects old responses after lifecycle reconnection", () => {
    const { bridge, controller, render, requests } = setup();
    const oldId = requests[0]!.id;
    const oldListener = bridge.onmessage!;
    controller.stop();
    expect(bridge.onmessage).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(controller.setBrightness(70)).toBe(false);
    oldListener({ data: JSON.stringify({ version: 1, type: "brightness", id: oldId, percent: 70 }) });
    expect(render).toHaveBeenCalledTimes(1);

    const reconnected = startPhotoframeBrightness(bridge, render);
    stops.push(reconnected.stop);
    expect(requests[1]!.id).not.toBe(oldId);
    bridge.onmessage?.({ data: JSON.stringify({ version: 1, type: "brightness", id: oldId, percent: 70 }) });
    expect(render).toHaveBeenLastCalledWith({ status: "connecting", percent: null });
    bridge.onmessage?.({ data: JSON.stringify({ version: 1, type: "brightness", id: requests[1]!.id, percent: 30 }) });
    expect(render).toHaveBeenLastCalledWith({ status: "ready", percent: 30 });
  });

  it("accepts synchronous native replies without leaking the deadline", () => {
    const render = vi.fn();
    const bridge: PhotoframeBridge = {
      onmessage: null,
      postMessage: (message) => {
        const request = photoframeBrightnessRequestSchema.parse(JSON.parse(message));
        bridge.onmessage?.({ data: JSON.stringify({
          version: 1, type: "brightness", id: request.id, percent: 70,
        }) });
      },
    };
    const controller = startPhotoframeBrightness(bridge, render);
    stops.push(controller.stop);
    expect(render).toHaveBeenLastCalledWith({ status: "ready", percent: 70 });
    expect(vi.getTimerCount()).toBe(0);
  });
});
