import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const started = performance.now();
const root = process.cwd();
const parent = path.join(root, ".test-runs");
mkdirSync(parent, { recursive: true, mode: 0o700 });
const dir = mkdtempSync(path.join(parent, "run-"));
const run = path.basename(dir);
const artifacts = {
  directory: dir, application: path.join(dir, "application.jsonl"),
  outcomes: path.join(dir, "outcomes.jsonl"), stdout: path.join(dir, "runner.stdout"),
  stderr: path.join(dir, "runner.stderr"), reporter: path.join(dir, "reporter-end.json"),
  lifecycle: path.join(dir, "lifecycle.jsonl"),
  incomplete: path.join(dir, "incomplete.jsonl"),
};
for (const file of Object.values(artifacts).filter(p => p !== dir)) {
  // Absence of reporter-end is meaningful; do not create a placeholder.
  if (file !== artifacts.reporter && file !== artifacts.incomplete) closeSync(openSync(file, "wx", 0o600));
}
const emit = (record: object) => {
  const line = JSON.stringify({ run, ...record }) + "\n";
  writeFileSync(artifacts.lifecycle, line, { flag: "a" });
  process.stdout.write(line);
};
const count = z.number().int().nonnegative();
const reportSchema = z.object({
  status: z.enum(["passed", "failed", "incomplete"]),
  counts: z.object({ passed: count, failed: count, skipped: count, todo: count, pending: count, total: count }),
  examples: z.array(z.object({ file: z.string().max(200), test: z.string().max(160), message: z.string().max(240) })).max(3),
});
emit({ kind: "start", status: "running", exitCode: null, counts: null, durationMs: 0, artifacts: dir });
const stdout = openSync(artifacts.stdout, "a");
const stderr = openSync(artifacts.stderr, "a");
let interrupted: NodeJS.Signals | null = null;
let timer: NodeJS.Timeout | undefined;
let spawnError: Error | undefined;
try {
  const child = spawn(process.execPath, [
    fileURLToPath(new URL("./vitest.mjs", import.meta.resolve("vitest/package.json"))), "run", ...process.argv.slice(2),
    "--reporter", fileURLToPath(new URL("./test-reporter.ts", import.meta.url)),
    "--no-color", "--no-watch", "--passWithNoTests=false",
  ], {
    cwd: root, stdio: ["ignore", stdout, stderr], detached: true,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", SHOW_MANAGER_TEST_RUN_DIR: dir },
  });
  const killGroup = (signal: NodeJS.Signals) => {
    if (!child.pid) return;
    try { process.kill(-child.pid, signal); }
    catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ESRCH")) throw error;
    }
  };
  const cancel = (signal: NodeJS.Signals) => {
    if (interrupted) return;
    interrupted = signal;
    // A task-owned process group, not an independent/persistent service.
    killGroup("SIGINT");
    // Leave time for Vitest's 10s teardown deadline before escalation.
    timer = setTimeout(() => killGroup("SIGKILL"), 15_000);
  };
  const onInt = () => cancel("SIGINT");
  const onTerm = () => cancel("SIGTERM");
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  child.on("error", error => {
    spawnError = error;
    writeFileSync(path.join(dir, "infrastructure.jsonl"), JSON.stringify({
      run, kind: "spawn_error", message: error.message, stack: error.stack,
    }) + "\n", { flag: "a", mode: 0o600 });
  });
  child.on("close", (code, signal) => {
    if (timer) clearTimeout(timer);
    process.off("SIGINT", onInt);
    process.off("SIGTERM", onTerm);
    let report: z.infer<typeof reportSchema> | undefined;
    let reportError: string | undefined;
    try {
      report = reportSchema.parse(JSON.parse(readFileSync(artifacts.reporter, "utf8")));
    } catch (error) {
      reportError = String(error);
      writeFileSync(path.join(dir, "infrastructure.jsonl"), JSON.stringify({
        run, kind: "completion_error", message: reportError, stack: error instanceof Error ? error.stack : null,
      }) + "\n", { flag: "a", mode: 0o600 });
    }
    const status = interrupted || signal || spawnError || !report || !existsSync(path.join(dir, "close-reached.json")) || existsSync(artifacts.incomplete) ? "incomplete"
      : code !== 0 ? (report.status === "passed" || report.status === "incomplete" ? "incomplete" : "failed") : report.status;
    // A dead/failed supervisor cannot be trusted to retire its descendants.
    if (status !== "passed") killGroup("SIGKILL");
    const exitCode = interrupted ? (interrupted === "SIGINT" ? 130 : 143)
      : status === "passed" && code === 0 ? 0 : code || 1;
    emit({
      kind: "complete", status, exitCode, childExitCode: code, signal,
      interrupted, durationMs: Math.round(performance.now() - started),
      counts: report?.counts ?? null, examples: report?.examples ?? [],
      previewsTruncated: true, artifacts: dir, reportError: reportError?.slice(0, 300), spawnError: spawnError?.message.slice(0, 240),
    });
    process.exitCode = exitCode;
  });
} catch (error) {
  writeFileSync(path.join(dir, "infrastructure.jsonl"), JSON.stringify({
    run, kind: "launch_error", message: String(error), stack: error instanceof Error ? error.stack : null,
  }) + "\n", { flag: "a", mode: 0o600 });
  emit({
    kind: "complete", status: "incomplete", exitCode: 1, counts: null,
    durationMs: Math.round(performance.now() - started), artifacts: dir,
    previewsTruncated: true, launchError: String(error).slice(0, 240),
  });
  process.exitCode = 1;
} finally {
  closeSync(stdout);
  closeSync(stderr);
}
