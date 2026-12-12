import { readFileSync } from "node:fs";
import { readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import request from "supertest";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createApp, createAppServices } from "../server/src/app";
import { MediaStore } from "../server/src/services/media-store";
import { ShowStateStore } from "../server/src/services/show-state-store";
import { ThumbnailService } from "../server/src/services/thumbnail-service";
import { libraryStateSchema, mediaAssetSchema } from "../shared/show-schema";
import { makeConfig, makeDraft, makeTempPaths } from "./test-helpers";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename), writeFile: vi.fn(fs.writeFile) };
});

const source = Buffer.from("synthetic uploaded image");
const thumbnail = Buffer.from("synthetic thumbnail");

async function fixture(options: {
  beforeThumbnail?: (input: string) => Promise<void>;
  failPng?: "conversion" | "probe" | "validation";
} = {}) {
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
      await options.beforeThumbnail?.(input);
      await writeFile(output, thumbnail);
      if (input.endsWith(".png") && options.failPng === "conversion") throw new Error("Synthetic conversion failure");
      return { stdout: "", stderr: "" };
    }
    if (command === "ffprobe") {
      const failure = args.at(-1)?.endsWith(".png") ? options.failPng : undefined;
      if (failure === "probe") throw new Error("Synthetic probe failure");
      const duration = failure === "validation" ? "not a duration" : undefined;
      return {
        stdout: JSON.stringify({ streams: [{ codec_type: "video", width: 800, height: 600, duration }] }),
        stderr: "",
      };
    }
    throw new Error("Unexpected media command");
  });
  const app = createApp({ ...services, mediaStore: new MediaStore(paths, services.store, thumbnails) });
  const upload = (filename: string) => request(app).post("/api/library/upload").attach("file", source, filename);
  return { app, paths, store: services.store, upload };
}

function conversionGate() {
  return { started: Promise.withResolvers<void>(), finish: Promise.withResolvers<void>() };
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

  it.each(["first", "second"] as const)("keeps both overlapping uploads when the %s conversion finishes first", async (winner) => {
    const first = conversionGate();
    const second = conversionGate();
    const { app, paths, store, upload } = await fixture({ beforeThumbnail: async (input) => {
      const gate = input.endsWith(".jpg") ? first : input.endsWith(".png") ? second : undefined;
      gate?.started.resolve();
      await gate?.finish.promise;
    } });
    await upload("saved.gif").expect(201);

    const firstRead = Promise.withResolvers<void>();
    const finishRead = Promise.withResolvers<void>();
    const bothAppends = Promise.withResolvers<void>();
    let reads = 0;
    let appends = 0;
    const getLibrary = vi.spyOn(store, "getLibrary").mockImplementation(async () => {
      // Take the real snapshot at read entry, then pause the first read before publication.
      const library = libraryStateSchema.parse(JSON.parse(readFileSync(paths.libraryFile, "utf8")));
      if (++reads === 1) {
        firstRead.resolve();
        await finishRead.promise;
      }
      return library;
    });
    const append = store.addLibraryItem.bind(store);
    const addLibraryItem = vi.spyOn(store, "addLibraryItem").mockImplementation((item) => {
      const pending = append(item);
      if (++appends === 2) bothAppends.resolve();
      return pending;
    });

    const uploads = [upload("first.jpg").expect(201).then()];
    onTestFinished(async () => {
      first.finish.resolve();
      second.finish.resolve();
      finishRead.resolve();
      await Promise.allSettled(uploads);
      getLibrary.mockRestore();
      addLibraryItem.mockRestore();
    });
    await first.started.promise;
    uploads.push(upload("second.png").expect(201).then());
    await second.started.promise;
    (winner === "first" ? first : second).finish.resolve();
    await firstRead.promise;
    (winner === "first" ? second : first).finish.resolve();
    await bothAppends.promise;
    finishRead.resolve();
    await Promise.all(uploads);
    getLibrary.mockRestore();
    addLibraryItem.mockRestore();

    const filenames = async () => {
      const response = await request(app).get("/api/library").expect(200);
      return libraryStateSchema.parse(response.body).items.map((item) => item.originalFilename).sort();
    };
    const afterOverlap = await filenames();
    await upload("next.webp").expect(201);
    const afterNext = await filenames();
    expect(afterOverlap).toEqual(["first.jpg", "saved.gif", "second.png"]);
    expect(afterNext).toEqual(["first.jpg", "next.webp", "saved.gif", "second.png"]);
  });

  it("keeps the previous complete library visible until publication", async () => {
    const { app, paths, upload } = await fixture();
    const previous = mediaAssetSchema.parse((await upload("saved.gif").expect(201)).body.item);
    const libraryBytes = await readFile(paths.libraryFile);
    const stateEntries = (await readdir(paths.stateDir)).sort();
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const publishing = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    // Stop a direct write after changing the visible file, or a staged write just before rename.
    vi.mocked(writeFile).mockImplementation(async (file, data, options) => {
      if (file === paths.libraryFile) {
        await fs.writeFile(file, "{", "utf8");
        publishing.resolve();
        await finish.promise;
      }
      await fs.writeFile(file, data, options);
    });
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (to === paths.libraryFile) {
        publishing.resolve();
        await finish.promise;
      }
      await fs.rename(from, to);
    });
    const pending = upload("new.jpg").then();
    onTestFinished(async () => {
      finish.resolve();
      await Promise.allSettled([pending]);
      vi.mocked(writeFile).mockReset();
      vi.mocked(rename).mockReset();
    });
    await publishing.promise;
    const visible = await request(app).get("/api/library");
    const visibleBytes = await readFile(paths.libraryFile);
    finish.resolve();
    const response = await pending;
    expect(visible.status).toBe(200);
    expect(visible.body).toEqual({ items: [previous] });
    expect(visibleBytes).toEqual(libraryBytes);
    expect(response.status).toBe(201);
    const committed = await request(app).get("/api/library").expect(200);
    expect(libraryStateSchema.parse(committed.body).items).toHaveLength(2);
    expect((await readdir(paths.stateDir)).sort()).toEqual(stateEntries);
  });

  it.each(["conversion", "probe", "validation"] as const)("removes unpublished files after a %s failure", async (failPng) => {
    const { app, paths, upload } = await fixture({ failPng });
    const previous = mediaAssetSchema.parse((await upload("saved.gif").expect(201)).body.item);
    const libraryBytes = await readFile(paths.libraryFile);

    await upload("unpublished.png").expect(500);
    await request(app).get("/api/library").expect(200, { items: [previous] });
    await expect(readFile(paths.libraryFile)).resolves.toEqual(libraryBytes);
    await expect(readFile(previous.sourcePath)).resolves.toEqual(source);
    await expect(readFile(previous.thumbnailPath)).resolves.toEqual(thumbnail);
    await expect(readdir(paths.uploadsDir)).resolves.toEqual([previous.id]);
  });

  it("keeps published bytes and accepts the next upload after a failed library replacement", async () => {
    const { app, paths, upload } = await fixture();
    const previous = mediaAssetSchema.parse((await upload("saved.gif").expect(201)).body.item);
    const libraryBytes = await readFile(paths.libraryFile);
    const stateEntries = (await readdir(paths.stateDir)).sort();
    vi.mocked(rename).mockRejectedValueOnce(new Error("Synthetic rename failure"));
    onTestFinished(() => { vi.mocked(rename).mockReset(); });

    await upload("unpublished.png").expect(500);
    await expect(readFile(paths.libraryFile)).resolves.toEqual(libraryBytes);
    await expect(readFile(previous.sourcePath)).resolves.toEqual(source);
    await expect(readFile(previous.thumbnailPath)).resolves.toEqual(thumbnail);
    await expect(readdir(paths.uploadsDir)).resolves.toEqual([previous.id]);
    expect((await readdir(paths.stateDir)).sort()).toEqual(stateEntries);
    const next = mediaAssetSchema.parse((await upload("next.webp").expect(201)).body.item);
    const library = await request(app).get("/api/library").expect(200);
    expect(libraryStateSchema.parse(library.body).items).toEqual([next, previous]);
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
