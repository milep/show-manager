import { beforeAll } from "vitest";
import { writeFileSync } from "node:fs";
import path from "node:path";

// Public worker ID and file identity from a supported suite hook.
// Collection-time output may precede this hook and has no worker attribution.
beforeAll(({}, suite) => {
  const worker = process.env.VITEST_WORKER_ID ?? null;
  const dir = process.env.SHOW_MANAGER_TEST_RUN_DIR;
  if (dir) writeFileSync(path.join(dir, `worker-${suite.file.id}.json`), JSON.stringify({
    file: suite.file.filepath, worker,
  }), { mode: 0o600 });
});
