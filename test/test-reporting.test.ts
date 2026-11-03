import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat, access } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

const root = process.cwd();
const owned = new Set<string>();
const records = (text: string): Array<Record<string, unknown>> =>
  text.trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
const readRecords = async (file: string) => records(await readFile(file, "utf8"));

afterEach(async () => {
  for (const dir of owned) {
    await rm(dir, { recursive: true, force: true });
    await expect(access(dir)).rejects.toMatchObject({ code: "ENOENT" });
    owned.delete(dir);
  }
});

async function fixture(files: Record<string, string>, extra = "") {
  await mkdir(".test-runs", { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(path.join(root, ".test-runs/fixture-"));
  owned.add(dir);
  const config = path.join(dir, "vitest.config.ts");
  await writeFile(config, `export default {
    test: { root: ${JSON.stringify(dir)}, include: ["*.test.ts"], maxWorkers: 2,
      setupFiles: [${JSON.stringify(path.join(root, "scripts/test-context.ts"))}], ${extra} }
  };`);
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(dir, name), content);
  return config;
}

async function run(config: string, args: string[] = [], interrupt?: "SIGINT" | "SIGTERM" | "supervisor-crash") {
  const child = spawn(process.execPath, [path.join(root, "scripts/test-runner.ts"), "--config", config, ...args], {
    cwd: root, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, OPENROUTER_API_KEY: "", YOUTUBE_DATA_API_KEY: "" },
  });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += String(chunk); });
  child.stderr.on("data", chunk => { stderr += String(chunk); });
  const closed = new Promise<number | null>((resolve, reject) => {
    child.on("error", reject); child.on("close", resolve);
  });
  let dir = "";
  try {
    await expect.poll(() => stdout.includes("\n"), { timeout: 10_000 }).toBe(true);
    const start = records(stdout)[0]!;
    expect(start).toMatchObject({ kind: "start", status: "running", exitCode: null });
    dir = String(start.artifacts);
    owned.add(dir);
    if (interrupt) {
      await expect.poll(async () => {
        return (await readFile(path.join(dir, "application.jsonl"), "utf8")).includes("ready");
      }, { timeout: 10_000 }).toBe(true);
      if (interrupt === "supervisor-crash") {
        process.kill(Number(await readFile(path.join(dir, "supervisor.pid"), "utf8")), "SIGKILL");
      } else child.kill(interrupt);
    }
    const code = await closed;
    expect(stderr).toBe("");
    const output = records(stdout);
    expect(output).toHaveLength(2);
    const end = output[1]!;
    expect(end).toMatchObject({ kind: "complete", exitCode: code, artifacts: dir });
    expect(end.durationMs).toBeGreaterThan(0);
    return { code, end, dir, output };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await closed;
  }
}

it("separates complete parallel multiline logs with stable source/worker attribution and private artifacts", async () => {
  const files = Object.fromEntries(["alpha", "beta"].map(name => [name + ".test.ts", `
    import { it } from "vitest";
    console.log("collection ${name}");
    it("${name}", async () => {
      process.stdout.write("${name}:raw-out\\n");
      process.stderr.write("${name}:raw-error\\n");
      console.log("${name}:0\\n" + "x".repeat(100_000));
      console.error("${name}:error\\nsecond line");
      await new Promise(r => setTimeout(r, 50));
      console.log("${name}:1");
    });
  `]));
  const config = await fixture(files);
  const { code, end, dir } = await run(config);
  expect(code).toBe(0);
  expect(end).toMatchObject({ status: "passed", counts: { passed: 2, failed: 0 } });
  const logs = await readRecords(path.join(dir, "application.jsonl"));
  for (const name of ["alpha", "beta"]) {
    const source = logs.filter(r => r.test === name);
    expect(source.length).toBeGreaterThanOrEqual(3);
    expect(source.every(r => String(r.file).endsWith(name + ".test.ts") && typeof r.worker === "string")).toBe(true);
    const content = source.map(r => r.content).join("");
    expect(content).toContain("x".repeat(100_000));
    expect(content.indexOf(name + ":0")).toBeLessThan(content.indexOf(name + ":1"));
    expect(source.find(r => String(r.content).includes(":error"))?.stream).toBe("stderr");
  }
  expect(new Set(logs.filter(r => r.test !== null).map(r => r.worker)).size).toBe(2);
  expect(logs.filter(r => String(r.content).startsWith("collection ")).every(r => r.test === null)).toBe(true);
  expect(await readFile(path.join(dir, "runner.stdout"), "utf8")).toContain("alpha:raw-out");
  expect(await readFile(path.join(dir, "runner.stderr"), "utf8")).toContain("beta:raw-error");
  expect(await readFile(path.join(dir, "runner.stdout"), "utf8")).not.toContain("alpha:0");
  expect((await stat(dir)).mode & 0o777).toBe(0o700);
  for (const file of await readdir(dir)) expect((await stat(path.join(dir, file))).mode & 0o077).toBe(0);
  expect(execFileSync("git", ["check-ignore", dir], { encoding: "utf8" }).trim()).toBe(dir);
  expect(await readRecords(path.join(dir, "lifecycle.jsonl"))).toHaveLength(2);
}, 20_000);

it("keeps assertion values, stacks and nested causes complete; bounds failure previews and counts skips/TODO separately", async () => {
  const config = await fixture({ "failure.test.ts": `
    import { expect, it } from "vitest";
    it("pass", () => {});
    it.skip("skip", () => {});
    it.todo("todo");
    for (let i = 0; i < 4; i++) it("failure " + i, () => {
      try { expect({ value: "a".repeat(30_000) }).toEqual({ value: "b".repeat(30_000) }); }
      catch (cause) { throw new Error("outer\\n" + "z".repeat(10_000), { cause }); }
    });
  ` });
  const { code, end, dir } = await run(config);
  expect(code).not.toBe(0);
  expect(end).toMatchObject({ status: "failed", counts: { passed: 1, failed: 4, skipped: 1, todo: 1, total: 7 } });
  expect(end.examples).toHaveLength(3);
  expect(JSON.stringify(end.examples).length).toBeLessThan(2000);
  const outcomes = await readRecords(path.join(dir, "outcomes.jsonl"));
  const failure = outcomes.find(r => r.test === "failure 0");
  const full = JSON.stringify(failure);
  expect(full).toContain("a".repeat(30_000));
  expect(full).toContain("b".repeat(30_000));
  expect(full).toContain("z".repeat(10_000));
  expect(full).toContain('"cause"');
  expect(full).toContain('"stack"');
}, 20_000);

it.each([["not-a-real-file"], ["-t", "^not-a-real-test$"]])("does not validate empty selection %j", async (...args) => {
  const config = await fixture({ "one.test.ts": 'import { it } from "vitest"; it("one", () => {});' });
  const { code, end } = await run(config, args);
  expect(code).not.toBe(0);
  expect(end.status).not.toBe("passed");
}, 20_000);

it("all skipped/TODO is incomplete, not failed or successful validation", async () => {
  const config = await fixture({ "skip.test.ts": 'import { it } from "vitest"; it.skip("skip", () => {}); it.todo("todo");' });
  const { code, end } = await run(config);
  expect(code).not.toBe(0);
  expect(end).toMatchObject({ status: "incomplete", counts: { passed: 0, failed: 0, skipped: 1, todo: 1 } });
}, 20_000);

it("keeps startup errors outside application/results and never accepts a missing reporter end", async () => {
  const config = await fixture({});
  const { code, end, dir } = await run(config, ["--not-a-vitest-option"]);
  expect(code).not.toBe(0);
  expect(end).toMatchObject({ status: "incomplete", counts: null });
  expect(await readFile(path.join(dir, "runner.stderr"), "utf8")).toContain("Unknown option");
  expect(await readFile(path.join(dir, "application.jsonl"), "utf8")).toBe("");
}, 20_000);

it("reports hook cleanup failures without turning passing cases into a successful run", async () => {
  const config = await fixture({ "cleanup.test.ts": `
    import { it, afterAll } from "vitest";
    it("pass", () => {});
    afterAll(() => { throw new Error("cleanup failed"); });
  ` });
  const { code, end, dir } = await run(config);
  expect(code).not.toBe(0);
  expect(end.status).toBe("failed");
  expect(await readFile(path.join(dir, "outcomes.jsonl"), "utf8")).toContain("cleanup failed");
}, 20_000);

it("surfaces reporter errors and crashes as incomplete", async () => {
  const config = await fixture({ "crash.test.ts": 'import { it } from "vitest"; it("crash", () => process.kill(process.pid, "SIGKILL"));' });
  const result = await run(config);
  expect(result.code).not.toBe(0);
  expect(result.end.status).toBe("incomplete");
  // Simulate an infrastructure error at a supported reporter hook.
  const dir = path.dirname(config);
  const broken = path.join(dir, "broken-reporter.ts");
  await writeFile(broken, 'export default class { onInit() { throw new Error("reporter fixture failure"); } }');
  const failure = await run(config, ["--reporter", broken]);
  expect(failure.code).not.toBe(0);
  expect(failure.end.status).toBe("incomplete");
  expect(await readFile(path.join(failure.dir, "runner.stderr"), "utf8")).toContain("reporter fixture failure");
}, 25_000);

it.each(["SIGINT", "SIGTERM"] as const)("%s marks interruption incomplete and closes task-owned runner/workers before returning", async (signal) => {
  const config = await fixture({ "wait.test.ts": `
    import { it } from "vitest";
    it("waiting", async () => {
      console.log("ready " + process.pid);
      await new Promise(r => setTimeout(r, 60_000));
    }, 70_000);
  ` });
  const { code, end, dir } = await run(config, [], signal);
  expect(code).toBe(signal === "SIGINT" ? 130 : 143);
  expect(end.status).toBe("incomplete");
  const logs = await readRecords(path.join(dir, "application.jsonl"));
  const pid = Number(String(logs.find(r => String(r.content).startsWith("ready "))?.content).trim().split(" ")[1]);
  expect(pid).toBeGreaterThan(0);
  await expect.poll(() => {
    try { process.kill(pid, 0); return false; } catch { return true; }
  }, { timeout: 5000 }).toBe(true);
}, 25_000);

it.each(["missing", "malformed"])("rejects %s reporter completion even when the framework exits zero", async (mode) => {
  const config = await fixture({ "pass.test.ts": 'import { it } from "vitest"; it("pass", () => {});' });
  const observer = path.join(path.dirname(config), "completion-reporter.ts");
  await writeFile(observer, `
    import { rmSync, writeFileSync } from "node:fs";
    import path from "node:path";
    export default class {
      async onTestRunEnd() {
        await new Promise(r => setTimeout(r, 100));
        const file = path.join(process.env.SHOW_MANAGER_TEST_RUN_DIR, "reporter-end.json");
        ${mode === "missing" ? 'rmSync(file);' : 'writeFileSync(file, \'{"status":"passed"}\');'}
      }
    }
  `);
  const { code, end } = await run(config, ["--reporter", observer]);
  expect(code).not.toBe(0);
  expect(end).toMatchObject({ status: "incomplete", childExitCode: 0, counts: null });
}, 20_000);

it.each(["error", "timeout"])("does not accept a global teardown %s after passed results", async (mode) => {
  const config = await fixture({ "pass.test.ts": 'import { it } from "vitest"; it("pass", () => {});' });
  const teardown = path.join(path.dirname(config), "teardown.ts");
  await writeFile(teardown, `export default () => () => {
    ${mode === "error" ? 'throw new Error("global cleanup failed", { cause: new Error("cleanup cause") });' : 'return new Promise(() => {});'}
  };`);
  await writeFile(config, (await readFile(config, "utf8")).replace("maxWorkers: 2,", `maxWorkers: 2, teardownTimeout: 300, globalSetup: [${JSON.stringify(teardown)}],`));
  const { code, end, dir } = await run(config);
  expect(code).not.toBe(0);
  expect(end).toMatchObject({ status: "incomplete", counts: { passed: 1 } });
  expect(await readFile(path.join(dir, "incomplete.jsonl"), "utf8")).not.toBe("");
  if (mode === "error") {
    const errors = await readFile(path.join(dir, "infrastructure.jsonl"), "utf8");
    expect(errors).toContain("global cleanup failed");
    expect(errors).toContain("cleanup cause");
  }
}, 20_000);

it("terminates surviving task-group descendants when the Vitest supervisor crashes", async () => {
  const config = await fixture({});
  const fixtureDir = path.dirname(config);
  const descendantFile = path.join(fixtureDir, "descendant.pid");
  await writeFile(path.join(fixtureDir, "survivor.test.ts"), `
    import { spawn } from "node:child_process";
    import { writeFileSync } from "node:fs";
    import { it } from "vitest";
    it("supervisor crash", async () => {
      const descendant = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      writeFileSync(${JSON.stringify(descendantFile)}, String(descendant.pid));
      console.log("ready");
      await new Promise(r => setTimeout(r, 60_000));
    }, 70_000);
  `);
  const observer = path.join(fixtureDir, "supervisor-reporter.ts");
  await writeFile(observer, `
    import { writeFileSync } from "node:fs";
    import path from "node:path";
    export default class {
      onInit() { writeFileSync(path.join(process.env.SHOW_MANAGER_TEST_RUN_DIR, "supervisor.pid"), String(process.pid), { mode: 0o600 }); }
    }
  `);
  let pid = 0;
  try {
    const { code, end } = await run(config, ["--reporter", observer], "supervisor-crash");
    pid = Number(await readFile(descendantFile, "utf8"));
    expect(pid).toBeGreaterThan(0);
    expect(code).not.toBe(0);
    expect(end).toMatchObject({ status: "incomplete", signal: "SIGKILL" });
    await expect.poll(() => {
      try { process.kill(pid, 0); return false; } catch { return true; }
    }, { timeout: 5000 }).toBe(true);
  } finally {
    // Even the old/broken launcher must not leave this synthetic survivor behind.
    if (!pid) {
      try { pid = Number(await readFile(descendantFile, "utf8")); }
      catch (error) { if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error; }
    }
    if (pid > 0) {
      try { process.kill(pid, "SIGKILL"); }
      catch (error) { if (!(error && typeof error === "object" && "code" in error && error.code === "ESRCH")) throw error; }
    }
  }
}, 25_000);

it.each(["timeout", "error", "delayed"])("waits for settled onClose work: %s", async (mode) => {
  const config = await fixture({ "pass.test.ts": 'import { it } from "vitest"; it("pass", () => {});' }, "teardownTimeout: 300,");
  const observer = path.join(path.dirname(config), "close-reporter.ts");
  await writeFile(observer, `
    import { writeFileSync } from "node:fs";
    import path from "node:path";
    export default class {
      onInit(ctx) {
        ctx.onClose(async () => {
          ${mode === "timeout" ? 'await new Promise(() => {});' : mode === "error" ? 'throw new Error("close callback failed", { cause: new Error("close cause") });' : 'await new Promise(r => setTimeout(r, 100));'}
          writeFileSync(path.join(process.env.SHOW_MANAGER_TEST_RUN_DIR, "callback-settled.json"), "true", { mode: 0o600 });
        });
      }
    }
  `);
  const { code, end, dir } = await run(config, ["--reporter", observer]);
  expect(end).toMatchObject({ counts: { passed: 1, failed: 0 } });
  if (mode === "delayed") {
    expect(code).toBe(0);
    expect(end.status).toBe("passed");
    expect(await readFile(path.join(dir, "callback-settled.json"), "utf8")).toBe("true");
    expect(await readFile(path.join(dir, "close-reached.json"), "utf8")).not.toBe("");
  } else {
    expect(code).not.toBe(0);
    expect(end.status).toBe("incomplete");
    expect(await readFile(path.join(dir, "incomplete.jsonl"), "utf8")).not.toBe("");
    if (mode === "timeout") {
      await expect(access(path.join(dir, "close-reached.json"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readRecords(path.join(dir, "incomplete.jsonl"))).toContainEqual(expect.objectContaining({ kind: "close_not_settled" }));
    } else {
      const errors = await readFile(path.join(dir, "infrastructure.jsonl"), "utf8");
      expect(errors).toContain("close callback failed");
      expect(errors).toContain("close cause");
    }
  }
}, 20_000);

it.each(["success", "failure"])("removes ShowStateStore roots after test %s", async (mode) => {
  const config = await fixture({});
  const rootsFile = path.join(path.dirname(config), "roots.jsonl");
  await writeFile(path.join(path.dirname(config), "store.test.ts"), `
    import { appendFileSync } from "node:fs";
    import { vi } from "vitest";
    import { ShowStateStore } from ${JSON.stringify(path.join(root, "server/src/services/show-state-store.ts"))};
    vi.mock(${JSON.stringify(path.join(root, "test/test-helpers.ts"))}, async (importOriginal) => {
      const original = await importOriginal();
      return { ...original, makeTempPaths: async () => {
        const paths = await original.makeTempPaths();
        appendFileSync(${JSON.stringify(rootsFile)}, JSON.stringify(paths.root) + "\\n", { mode: 0o600 });
        return paths;
      } };
    });
    ${mode === "failure" ? `
      vi.spyOn(ShowStateStore.prototype, "saveDraftShow").mockRejectedValue(new Error("synthetic store failure"));
      vi.spyOn(ShowStateStore.prototype, "saveLibrary").mockResolvedValue({ items: [] });
    ` : ""}
    import ${JSON.stringify(path.join(root, "test/show-state-store.test.ts"))};
  `);
  let result: Awaited<ReturnType<typeof run>>;
  let roots: string[] = [];
  try {
    result = await run(config);
  } finally {
    const content = await readFile(rootsFile, "utf8").catch((error: unknown) => {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return "";
      throw error;
    });
    roots = content.trim().split("\n").filter(Boolean).map(line => {
      const dir: unknown = JSON.parse(line);
      if (typeof dir !== "string") throw new Error("Expected a recorded temporary root");
      return dir;
    });
    for (const dir of roots) owned.add(dir);
  }
  expect(new Set(roots).size).toBe(2);
  expect(result.code === 0).toBe(mode === "success");
  expect(result.end).toMatchObject({ counts: { passed: mode === "success" ? 2 : 0, failed: mode === "failure" ? 2 : 0 } });
  for (const dir of roots) await expect(access(dir)).rejects.toMatchObject({ code: "ENOENT" });
}, 20_000);
