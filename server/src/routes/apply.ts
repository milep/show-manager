import { Router } from "express";
import type { ApplyResponse } from "../../../shared/show-schema.js";
import type { AppServices } from "../app.js";
import type { BuiltBundle } from "../services/playlist-bundle.js";
import type { ApplyAttempt } from "../services/rasp-controller.js";
import { buildStatusResponse } from "./status.js";

async function buildAndApply(services: AppServices): Promise<ApplyAttempt> {
  let bundle: BuiltBundle;
  try {
    const [draft, library] = await Promise.all([services.store.getDraftShow(), services.store.getLibrary()]);
    bundle = await services.bundleService.build(draft, library);
  } catch (error) {
    console.error("show apply build failed", error);
    return { outcome: { kind: "failed-before-activation", step: "build" }, observation: null };
  }
  return services.raspController.applyBundle(bundle);
}

export function createApplyRouter(services: AppServices) {
  const router = Router();

  router.post("/api/show/apply", async (_request, response) => {
    if (services.runtime.applyInProgress) {
      response.status(409).json({ outcome: { kind: "busy" } } satisfies ApplyResponse);
      return;
    }

    services.runtime.applyInProgress = true;
    try {
      const { outcome, observation } = await buildAndApply(services);
      const remoteStatus = observation ?? await services.raspController.status();
      // A broken local status read must not erase the known activation outcome or Pi observation.
      const status = await Promise.all([services.store.getDraftShow(), services.store.getLastApplied()])
        .then(([draft, lastApplied]) => {
          const { remoteStatus: _observation, ...localStatus } = buildStatusResponse({ draft, lastApplied, remoteStatus, applyInProgress: false });
          return localStatus;
        })
        .catch((error: unknown) => {
          console.error("show apply status read failed", error);
          return null;
        });
      response.status(outcome.kind === "applied" ? 200 : 500).json({ outcome, status, remoteStatus } satisfies ApplyResponse);
    } finally {
      services.runtime.applyInProgress = false;
    }
  });

  return router;
}
