import { createHash } from "node:crypto";
import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DataRootPaths } from "./data-root.js";
import { runCommand, type CommandRunner } from "./run-command.js";

export class PhotoframeImageError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

// One current file, no media library entries or retained upload history.
export class PhotoframeImageStore {
  private replacing = false;
  private readonly file: string;

  constructor(private readonly paths: DataRootPaths, private readonly run: CommandRunner = runCommand) {
    this.file = path.join(paths.stateDir, "photoframe.png");
  }

  async read(): Promise<Buffer | null> {
    try { return await readFile(this.file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async version(): Promise<string | null> {
    const image = await this.read();
    return image ? createHash("sha256").update(image).digest("hex") : null;
  }

  async replace(image: Buffer): Promise<string> {
    const png = image.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
    const jpeg = image.length >= 3 && image[0] === 255 && image[1] === 216 && image[2] === 255;
    if (!png && !jpeg) throw new PhotoframeImageError("Choose a PNG or JPEG image.", 400);
    if (this.replacing) throw new PhotoframeImageError("Another image is being replaced. Please wait.", 409);
    this.replacing = true;
    let directory: string | undefined;
    try {
      directory = await mkdtemp(path.join(this.paths.runtimeDir, "photoframe-upload-"));
      const source = path.join(directory, png ? "source.png" : "source.jpg");
      const output = path.join(directory, "frame.png");
      await writeFile(source, image, { flag: "wx" });
      await this.run("ffmpeg", [
        "-nostdin", "-v", "error", "-y", "-max_alloc", "67108864",
        "-protocol_whitelist", "file,pipe", "-threads", "1", "-c:v", png ? "png" : "mjpeg",
        "-i", source, "-frames:v", "1", "-filter_threads", "1",
        "-vf", "scale=w='min(1280,iw)':h='min(800,ih)':force_original_aspect_ratio=decrease",
        "-threads", "1", output,
      ], { timeoutMs: 15000 });
      const info = await stat(output);
      if (!info.size || info.size > 5 * 1024 * 1024) {
        throw new PhotoframeImageError("The converted image exceeds the frame's 5 MiB limit.", 400);
      }
      const version = createHash("sha256").update(await readFile(output)).digest("hex");
      await rename(output, this.file);
      return version;
    } finally {
      try { if (directory) await rm(directory, { recursive: true, force: true }); }
      finally { this.replacing = false; }
    }
  }
}
