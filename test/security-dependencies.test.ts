import { gzipSync } from "node:zlib";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../server/src/app";
import { photoframeTimeSchema } from "../shared/show-schema";

describe("patched dependency failure paths", () => {
  it("validates browser payloads without dynamic code under the photoframe CSP", () => {
    const dynamicCode = vi.spyOn(globalThis, "Function").mockImplementation(function () {
      throw new EvalError("Content Security Policy blocks dynamic code");
    });
    try {
      expect(photoframeTimeSchema.parse({ imageVersion: null, now: "2026-01-01T12:00:00Z", time: "12:00:00" })).toMatchObject({ time: "12:00:00" });
      expect(dynamicCode).not.toHaveBeenCalled();
    } finally {
      dynamicCode.mockRestore();
    }
  });

  it("rejects an oversized constrained Zod collection before parsing every element", () => {
    const element = vi.fn((value: unknown) => value);
    const schema = z.array(z.preprocess(element, z.string())).max(10);
    const result = schema.safeParse(Array.from({ length: 2000 }, () => ({})));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toMatchObject([{ code: "too_big" }]);
    expect(element).not.toHaveBeenCalled();
  });

  it("keeps trust limited to loopback including IPv4-mapped IPv6 peers", () => {
    const app = createApp({} as never);
    const trust: unknown = app.get("trust proxy fn");
    expect(trust).toBeTypeOf("function");
    if (typeof trust !== "function") throw new Error("Missing proxy trust function");
    for (const ip of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) expect(trust(ip)).toBe(true);
    for (const ip of ["192.0.2.1", "::ffff:192.0.2.1", "2001:db8::1"]) expect(trust(ip)).toBe(false);
  });

  it("contains compressed-body trailing bytes and incomplete multipart without writes or process failure", async () => {
    const save = vi.fn();
    const app = createApp({ store: { saveDraftShow: save }, mediaStore: { saveUpload: save } } as never);
    const compressed = Buffer.concat([gzipSync('{"playlist":[]}'), Buffer.from("trailing garbage")]);
    const json = await request(app).put("/api/show").set("Content-Type", "application/json")
      .set("Content-Encoding", "gzip").send(compressed).timeout({ response: 1000, deadline: 2000 });
    expect(json.status).toBe(500); // Preserve the app's existing generic parser-error response.
    expect(json.body.error).toMatch(/incorrect header check/i);
    const multipart = await request(app).post("/api/library/upload")
      .set("Content-Type", "multipart/form-data; boundary=fixture")
      .send('--fixture\r\nContent-Disposition: form-data; name="file"; filename="x.jpg"\r\nContent-Type: image/jpeg\r\n\r\npartial')
      .timeout({ response: 1000, deadline: 2000 });
    expect(multipart.status).toBe(500);
    expect(multipart.body.error).toMatch(/Unexpected end of form/i);
    expect(save).not.toHaveBeenCalled();
    const healthy = await request(app).get("/status");
    expect(healthy.status).toBe(200);
    expect(healthy.text).toBe("ok");
  });
});
