import { createHash } from "node:crypto";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, createAppServices, type AppServices } from "../server/src/app";
import { PhotoframeImageStore } from "../server/src/services/photoframe-image-store";
import { MAX_PHOTOFRAME_UPLOAD_BYTES } from "../shared/show-schema";
import { makeConfig, makeTempPaths } from "./test-helpers";

const png = Buffer.from("89504e470d0a1a0a", "hex");
const image = (name: string) => Buffer.concat([png, Buffer.from(name)]);
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

describe("single photoframe image replacement", () => {
  let services: AppServices;
  const run = vi.fn(async (_command: string, args: string[]) => {
    const input = await readFile(args[args.indexOf("-i") + 1]!);
    await writeFile(args.at(-1)!, Buffer.concat([png, Buffer.from("converted:"), input]));
    return { stdout: "", stderr: "" };
  });

  beforeEach(async () => {
    run.mockClear();
    const paths = await makeTempPaths();
    services = createAppServices(makeConfig(paths.root), paths);
    services.photoframeImage = new PhotoframeImageStore(paths, run);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    services.youtubeStore.close();
    await rm(services.paths.root, { recursive: true, force: true });
  });

  const upload = (services: AppServices, bytes: Buffer) => request(createApp(services))
    .post("/api/photoframe/image").attach("file", bytes, "arbitrary-client-name.png");

  it("replaces one fixed file, exposes a revision and never retains prior uploads", async () => {
    const app = createApp(services);
    expect((await request(app).get("/api/photoframe/time")).body.imageVersion).toBeNull();
    expect((await request(app).get("/assets/photoframe-current.png")).status).toBe(404);
    const first = await upload(services, image("first"));
    expect(first.status).toBe(200);
    const firstImage = await services.photoframeImage.read();
    expect(first.body.imageVersion).toBe(hash(firstImage!));
    const second = await upload(services, image("second"));
    expect(second.status).toBe(200);
    expect(second.body.imageVersion).not.toBe(first.body.imageVersion);
    const current = await services.photoframeImage.read();
    expect(second.body.imageVersion).toBe(hash(current!));
    expect(await readdir(services.paths.stateDir).then(names => names.filter(name => name.startsWith("photoframe")))).toEqual(["photoframe.png"]);
    expect(await readdir(services.paths.runtimeDir).then(names => names.filter(name => name.startsWith("photoframe-upload-")))).toEqual([]);
    expect((await services.store.getLibrary()).items).toEqual([]);
    const metadata = await request(app).get("/api/photoframe/time");
    expect(metadata.body.imageVersion).toBe(second.body.imageVersion);
    // A metadata/image race is safe: old version aliases still serve the current file.
    const shown = await request(app).get(`/assets/photoframe-current-${first.body.imageVersion}.png`);
    expect(shown.status).toBe(200);
    expect(shown.headers["content-type"]).toContain("image/png");
    expect(shown.headers["cache-control"]).toBe("no-store");
    expect(shown.headers["x-content-type-options"]).toBe("nosniff");
    expect(shown.body).toEqual(current);
    expect(run).toHaveBeenCalledWith("ffmpeg", expect.arrayContaining([
      "-protocol_whitelist", "file,pipe", "-frames:v", "1",
      "scale=w='min(1280,iw)':h='min(800,ih)':force_original_aspect_ratio=decrease",
    ]), { timeoutMs: 15000 });
  });

  it("rejects invalid, missing, oversized and cross-origin submissions before replacement", async () => {
    await upload(services, image("previous"));
    const previous = await services.photoframeImage.read();
    run.mockClear();
    expect((await upload(services, Buffer.from("<svg>not PNG</svg>"))).status).toBe(400);
    expect((await request(createApp(services)).post("/api/photoframe/image")).status).toBe(400);
    expect((await upload(services, Buffer.alloc(MAX_PHOTOFRAME_UPLOAD_BYTES + 1))).status).toBe(400);
    expect((await request(createApp(services)).post("/api/photoframe/image")
      .set("Origin", "https://foreign.invalid").attach("file", image("evil"), "x.png")).status).toBe(403);
    expect(run).not.toHaveBeenCalled();
    expect(await services.photoframeImage.read()).toEqual(previous);
  });

  it("checks the complete origin including trusted proxy scheme", async () => {
    const app = createApp(services);
    const rejected = await request(app).post("/api/photoframe/image")
      .set("Host", "example.test").set("X-Forwarded-Proto", "https").set("Origin", "http://example.test")
      .attach("file", image("wrong scheme"), "x.png");
    expect(rejected.status).toBe(403);
    expect(run).not.toHaveBeenCalled();
    const accepted = await request(app).post("/api/photoframe/image")
      .set("Host", "example.test").set("X-Forwarded-Proto", "https").set("Origin", "https://example.test")
      .attach("file", image("same origin"), "x.png");
    expect(accepted.status).toBe(200);
  });

  it("keeps upload, metadata and current image inaccessible to public QR sessions", async () => {
    const app = createApp(services);
    expect((await request(app).post("/api/photoframe/image").set("x-show-manager-access", "public")).status).toBe(401);
    vi.spyOn(services.authService, "isValidSession").mockResolvedValue(true);
    expect((await request(app).post("/api/photoframe/image").set("x-show-manager-access", "public")).status).toBe(403);
    expect((await request(app).get("/api/photoframe/time").set("x-show-manager-access", "public")).status).toBe(403);
    expect((await request(app).get("/assets/photoframe-current.png").set("x-show-manager-access", "public")).status).toBe(403);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([["decoder error", 500], ["output over 5 MiB", 400]] as const)(
    "preserves the current image and cleans scratch data after %s", async (failure, status) => {
      const app = createApp(services);
      const before = await readdir(services.paths.runtimeDir);
      const previous = await upload(services, image("previous")).expect(200);
      const shown = await request(app).get("/assets/photoframe-current.png").expect(200);
      if (failure === "decoder error") {
        run.mockRejectedValueOnce(new Error("Synthetic decoder failure"));
      } else {
        run.mockImplementationOnce(async (_command, args) => {
          await writeFile(args.at(-1)!, Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024 + 1 - png.length)]));
          return { stdout: "", stderr: "" };
        });
      }
      await upload(services, image("candidate")).expect(status);
      const metadata = await request(app).get("/api/photoframe/time").expect(200);
      expect(metadata.body.imageVersion).toBe(previous.body.imageVersion);
      const current = await request(app).get("/assets/photoframe-current.png").expect(200);
      expect(current.body).toEqual(shown.body);
      expect((await readdir(services.paths.runtimeDir)).sort()).toEqual(before.sort());
      await upload(services, image("recovery")).expect(200);
    },
  );

  it("serializes replacements without hiding the old image while conversion is pending", async () => {
    await services.photoframeImage.replace(image("old"));
    const old = await services.photoframeImage.read();
    let release!: () => void;
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    run.mockImplementationOnce(async (_command, args) => {
      started();
      await gate;
      await writeFile(args.at(-1)!, image("new"));
      return { stdout: "", stderr: "" };
    });
    const replacing = services.photoframeImage.replace(image("new"));
    try {
      await ready;
      await expect(services.photoframeImage.replace(image("overlap"))).rejects.toMatchObject({ status: 409 });
      expect(await services.photoframeImage.read()).toEqual(old);
    } finally { release(); await replacing; }
    expect(await services.photoframeImage.read()).toEqual(image("new"));
    expect(await readFile(path.join(services.paths.stateDir, "photoframe.png"))).toEqual(image("new"));
  });
});
