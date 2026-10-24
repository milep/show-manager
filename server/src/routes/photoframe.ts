import { Router } from "express";
import multer from "multer";
import { MAX_PHOTOFRAME_UPLOAD_BYTES, photoframeImageUpdateSchema, photoframeTimeSchema } from "../../../shared/show-schema.js";
import type { AppServices } from "../app.js";
import { PUBLIC_ACCESS_HEADER, PUBLIC_ACCESS_VALUE } from "../config.js";
import { PhotoframeImageError } from "../services/photoframe-image-store.js";

export function createPhotoframeRouter(services: AppServices) {
  const router = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PHOTOFRAME_UPLOAD_BYTES, files: 1, fields: 0 } });

  router.get("/api/photoframe/time", async (_request, response, next) => {
    try {
      const now = new Date();
      const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
        .map((part) => String(part).padStart(2, "0")).join(":");
      // Reuse the existing frame-allowed API; no Android/Pi allowlist expansion.
      response.set("Cache-Control", "no-store").json(photoframeTimeSchema.parse({
        now: now.toISOString(), time, imageVersion: await services.photoframeImage.version(),
      }));
    } catch (error) { next(error); }
  });

  router.post("/api/photoframe/image", (request, response, next) => {
    const origin = request.get("origin");
    try {
      if (origin && origin !== new URL(`${request.protocol}://${request.get("host")}`).origin) {
        response.status(403).json({ error: "Same-origin upload required." });
        return;
      }
    } catch {
      response.status(403).json({ error: "Same-origin upload required." });
      return;
    }
    upload.single("file")(request, response, (error: unknown) => {
      if (error) {
        response.status(400).json({ error: "Choose one PNG or JPEG image up to 10 MiB." });
        return;
      }
      next();
    });
  }, async (request, response, next) => {
    try {
      if (!request.file) {
        response.status(400).json({ error: "Choose an image." });
        return;
      }
      const imageVersion = await services.photoframeImage.replace(request.file.buffer);
      response.json(photoframeImageUpdateSchema.parse({ imageVersion }));
    } catch (error) {
      if (error instanceof PhotoframeImageError) response.status(error.status).json({ error: error.message });
      else next(error);
    }
  });

  // The suffix only busts WebView's image cache. Every alias reads the ONE current
  // file, including if another upload wins between metadata and the image GET.
  router.get(/^\/assets\/photoframe-current(?:-[a-f0-9]{64})?\.png$/, async (request, response, next) => {
    try {
      if (request.header(PUBLIC_ACCESS_HEADER) === PUBLIC_ACCESS_VALUE) {
        response.status(403).end();
        return;
      }
      const image = await services.photoframeImage.read();
      response.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      if (!image) { response.status(404).end(); return; }
      response.type("png").send(image);
    } catch (error) { next(error); }
  });
  return router;
}
