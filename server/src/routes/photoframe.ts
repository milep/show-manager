import { Router } from "express";
import { photoframeTimeSchema } from "../../../shared/show-schema.js";

export function createPhotoframeRouter() {
  const router = Router();
  router.get("/api/photoframe/time", (_request, response) => {
    const now = new Date();
    const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
      .map((part) => String(part).padStart(2, "0")).join(":");
    response.set("Cache-Control", "no-store").json(photoframeTimeSchema.parse({
      now: now.toISOString(),
      time,
    }));
  });
  return router;
}
