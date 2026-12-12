import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import request from "supertest";
import { describe, expect, it, onTestFinished } from "vitest";
import { createApp, createAppServices } from "../server/src/app";
import { MediaStore } from "../server/src/services/media-store";
import { ShowStateStore } from "../server/src/services/show-state-store";
import { ThumbnailService } from "../server/src/services/thumbnail-service";
import { libraryStateSchema, mediaAssetSchema } from "../shared/show-schema";
import { makeConfig, makeDraft, makeTempPaths } from "./test-helpers";

const source = Buffer.from("synthetic uploaded image");
const thumbnail = Buffer.from("synthetic thumbnail");

async function fixture(probeDuration?: string) {
  const paths = await makeTempPaths();
  onTestFinished(() => rm(paths.root, { recursive: true, force: true }));
  const services = createAppServices(makeConfig(paths.root), paths);
  onTestFinished(() => services.youtubeStore.close());
  const thumbnails = new ThumbnailService(async (command, args) => {
    if (command === "ffmpeg") {
      const input = args[args.indexOf("-i") + 1];
      const output = args.at(-1);
      if (!input || !output) throw new Error("Missing thumbnail input or output");
      expect(await readFile(input)).toEqual(source);
      await writeFile(output, thumbnail);
      return { stdout: "", stderr: "" };
    }
    if (command === "ffprobe") {
      return {
        stdout: JSON.stringify({ streams: [{ codec_type: "video", width: 800, height: 600, duration: probeDuration }] }),
        stderr: "",
      };
    }
    throw new Error("Unexpected media command");
  });
  const app = createApp({ ...services, mediaStore: new MediaStore(paths, services.store, thumbnails) });
  return { app, paths };
}

describe("display media and draft routes", () => {
  it("uploads, lists and previews media, then saves a draft that references it without applying", async () => {
    const { app, paths } = await fixture();
    const upload = await request(app).post("/api/library/upload").attach("file", source, "frame.jpg").expect(201);
    const item = mediaAssetSchema.parse(upload.body.item);
    expect(item).toMatchObject({ kind: "image", originalFilename: "frame.jpg", width: 800, height: 600 });
    const library = await request(app).get("/api/library").expect(200);
    expect(libraryStateSchema.parse(library.body).items).toEqual([item]);
    const preview = await request(app).get(item.thumbnailUrl).expect(200).expect("Content-Type", /^image\/jpeg/);
    expect(preview.body).toEqual(thumbnail);

    const draft = makeDraft({ playlist: [{ id: "entry-1", sourceMediaId: item.id }] });
    await request(app).put("/api/show").send(draft).expect(200);
    const reopened = new ShowStateStore(paths);
    await expect(reopened.getDraftShow()).resolves.toEqual(draft);
    await expect(reopened.getLastApplied()).resolves.toBeNull();
  });

  it("does not publish an upload with invalid metadata from the media tool", async () => {
    const { app } = await fixture("not a duration");
    const upload = await request(app).post("/api/library/upload").attach("file", source, "frame.jpg");
    expect(upload.status).toBeGreaterThanOrEqual(400);
    await request(app).get("/api/library").expect(200, { items: [] });
  });

  it("publishes no media for an unsupported upload and preserves the draft on an unknown reference", async () => {
    const { app, paths } = await fixture();
    const before = await request(app).get("/api/show").expect(200);
    const upload = await request(app).post("/api/library/upload").attach("file", source, "frame.txt");
    expect(upload.status).toBeGreaterThanOrEqual(400);
    await expect(readdir(paths.uploadsDir)).resolves.toEqual([]);
    await request(app).get("/api/library").expect(200, { items: [] });

    const invalid = makeDraft({ playlist: [{ id: "entry-1", sourceMediaId: "missing" }] });
    await request(app).put("/api/show").send(invalid).expect(400);
    await request(app).get("/api/show").expect(200, before.body);
  });
});
