import { Router } from "express";
import { displayControlRequestSchema, displaysStatusSchema } from "../../../shared/show-schema.js";
import type { AppServices } from "../app.js";
import { PUBLIC_ACCESS_HEADER, PUBLIC_ACCESS_VALUE } from "../config.js";

export function createDisplaysRouter(services: AppServices) {
  const router = Router();
  // Keep an explicit trusted boundary even if the public allowlist changes.
  router.use("/api/displays", (request, response, next) => {
    if (request.header(PUBLIC_ACCESS_HEADER) === PUBLIC_ACCESS_VALUE) {
      response.status(403).json({ error: "Trusted access required." });
      return;
    }
    response.set("Cache-Control", "no-store");
    next();
  });
  router.get("/api/displays", async (_request, response, next) => {
    try {
      response.json(displaysStatusSchema.parse(await services.displayController.status()));
    } catch (error) { next(error); }
  });
  router.post("/api/displays", async (request, response, next) => {
    // Mutations require an explicit matching origin, not merely absent evidence
    // of a foreign origin. The normal browser JSON request supplies this header.
    const origin = request.get("origin");
    try {
      if (!origin || origin !== new URL(`${request.protocol}://${request.get("host")}`).origin
          || request.get("sec-fetch-site") === "cross-site") {
        response.status(403).json({ error: "Same-origin display control required." });
        return;
      }
    } catch {
      response.status(403).json({ error: "Same-origin display control required." });
      return;
    }
    const parsed = displayControlRequestSchema.safeParse(request.body);
    if (!request.is("application/json") || !parsed.success) {
      response.status(400).json({ error: "Expected JSON action: off or resume." });
      return;
    }
    try {
      // Partial and unknown results remain structured; HTTP 200 is not a claim
      // that either device reached its desired state.
      response.json(displaysStatusSchema.parse(await services.displayController.control(parsed.data.action)));
    } catch (error) { next(error); }
  });
  return router;
}
