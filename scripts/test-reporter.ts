import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Reporter, TestCase, TestModule, Vitest } from "vitest/node";

export function encode(value: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "bigint") return String(item);
    if (item && typeof item === "object") {
      if (seen.has(item)) return "[Circular/repeated reference]";
      seen.add(item);
      if (item instanceof Error) return Object.fromEntries(
        Object.getOwnPropertyNames(item).map(key => [key, Reflect.get(item, key)]),
      );
    }
    return item;
  });
}

export default class AgentReporter implements Reporter {
  private ctx!: Vitest;
  private sequence = 0;
  private reported = new Set<string>();
  private teardownGuard: NodeJS.Timeout | undefined;
  private dir = process.env.SHOW_MANAGER_TEST_RUN_DIR!;
  private run = path.basename(this.dir);

  private record(file: string, data: object) {
    appendFileSync(path.join(this.dir, file), encode({ run: this.run, sequence: ++this.sequence, ...data }) + "\n", { mode: 0o600 });
  }

  onInit(ctx: Vitest) {
    this.ctx = ctx;
    ctx.onClose(() => {
      // Observe the cached close promise without returning it to onClose:
      // returning it would make close wait for itself. Defer until it is cached.
      queueMicrotask(() => {
        void ctx.close().then(() => {
          if (this.teardownGuard) clearTimeout(this.teardownGuard);
          writeFileSync(path.join(this.dir, "close-reached.json"), encode({ run: this.run }), { mode: 0o600 });
        }, (error: unknown) => {
          if (this.teardownGuard) clearTimeout(this.teardownGuard);
          this.record("infrastructure.jsonl", { kind: "close_error", error });
          this.record("incomplete.jsonl", { kind: "close_error" });
          process.exitCode = 1;
        });
      });
    });
    // Vitest 4 logs close/global-teardown errors without necessarily changing
    // its exit code. Observe the logger API, never parse its formatted output.
    const original = ctx.logger.error.bind(ctx.logger);
    ctx.logger.error = (...args: unknown[]) => {
      this.record("infrastructure.jsonl", { kind: "runner_error", errors: args });
      this.record("incomplete.jsonl", { kind: "runner_error" });
      original(...args);
    };
  }

  private worker(module: TestModule | undefined): string | null {
    if (!module) return null;
    const file = path.join(this.dir, `worker-${module.id}.json`);
    if (!existsSync(file)) return null;
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (data && typeof data === "object" && "worker" in data && typeof data.worker === "string") return data.worker;
    return null;
  }

  onProcessTimeout() {
    this.record("incomplete.jsonl", { kind: "teardown_timeout" });
  }

  onUserConsoleLog: NonNullable<Reporter["onUserConsoleLog"]> = (log) => {
    const entity = log.taskId ? this.ctx.state.getReportedEntityById(log.taskId) : undefined;
    const module = entity?.type === "module" ? entity : entity?.module;
    this.record("application.jsonl", {
      kind: "console", stream: log.type, time: log.time, taskId: log.taskId ?? null,
      file: module?.moduleId ?? null, worker: this.worker(module),
      test: entity?.type === "test" ? entity.fullName : null,
      scope: entity?.type ?? null, content: log.content, origin: log.origin ?? null,
    });
  };

  private test(test: TestCase) {
    this.reported.add(test.id);
    const result = test.result();
    this.record("outcomes.jsonl", {
      kind: "test", id: test.id, file: test.module.moduleId, test: test.fullName,
      worker: this.worker(test.module), mode: test.options.mode,
      result, diagnostic: test.diagnostic(),
    });
  }

  onTestCaseResult(test: TestCase) { this.test(test); }

  onTestRunEnd: NonNullable<Reporter["onTestRunEnd"]> = (modules, errors, reason) => {
    // A pending promise alone does not keep Node alive. Keep this watchdog
    // referenced until all close work settles, not just until callbacks start.
    this.teardownGuard = setTimeout(() => {
      this.record("incomplete.jsonl", { kind: "close_not_settled" });
      process.exitCode = 1;
    }, this.ctx.config.teardownTimeout + 1000);
    const counts = { passed: 0, failed: 0, skipped: 0, todo: 0, pending: 0, total: 0 };
    const examples: Array<{ file: string; test: string; message: string }> = [];
    for (const module of modules) {
      for (const suite of [module, ...module.children.allSuites()]) {
        this.record("outcomes.jsonl", {
          kind: suite.type, id: suite.id, file: module.moduleId,
          worker: this.worker(module), state: suite.state(), errors: suite.errors(),
        });
      }
      for (const test of module.children.allTests()) {
        const result = test.result();
        counts.total++;
        if (test.options.mode === "todo") counts.todo++;
        else counts[result.state]++;
        // Skipped cases may not produce onTestCaseResult.
        if (!this.reported.has(test.id)) this.test(test);
        if (result.state === "failed" && examples.length < 3) examples.push({
          file: module.moduleId.slice(-200), test: test.fullName.slice(0, 160),
          message: String(result.errors[0]?.message ?? "Test failed").slice(0, 240),
        });
      }
    }
    this.record("outcomes.jsonl", { kind: "run_end", reason, errors, counts });
    const incomplete = reason === "interrupted" || errors.length > 0 || counts.pending > 0 || modules.some(m => ["pending", "queued"].includes(m.state()));
    const failed = reason === "failed" || errors.length > 0 || counts.failed > 0 || modules.some(m => !m.ok());
    const status = incomplete ? "incomplete" : failed ? "failed" : counts.passed === 0 ? "incomplete" : "passed";
    writeFileSync(path.join(this.dir, "reporter-end.json"), encode({ status, reason, counts, examples }), { mode: 0o600 });
  };
}
