import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { z } from "zod";
import { adbCommandFailure, TvPreparationError } from "./adb-youtube-controller.js";
import { presenterReaderSource } from "./presenter-reader-source.js";
import type { YoutubeQueueScheduler } from "./youtube-queue-scheduler.js";

const frameSchema = z.object({
  type: z.literal("hasacool"),
  version: z.literal(1),
  action: z.enum(["play", "pause", "next", "start-pippalot", "pause-tv-off"]),
  at: z.number().int().nonnegative().safe(),
}).strict();
const MAX_FRAME = 256;
const FRESH_MS = 2_000;
const DEBOUNCE_MS = 300;
// Local SSH exit does not prove remote EOF. Wait out Python's 10s lease,
// including on startup when a previous backend process may have left a reader.
const LEASE_WAIT_MS = 12_000;

type SpawnReader = (args: string[]) => ChildProcessWithoutNullStreams;
const spawnReader: SpawnReader = (args) => spawn("ssh", args, { stdio: ["pipe", "pipe", "pipe"] });

function shellEscape(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function failureDetail(error: unknown): string {
  if (error instanceof TvPreparationError) return `tv-preparation phase=${error.phase} failure=${error.failure}`;
  // Exact application messages only. Runner errors can include arbitrary stderr.
  const message = error instanceof Error ? error.message : "";
  switch (message) {
    case "Pippalot playlist is not cached.": return "pippalot-not-cached";
    case "Pippalot playlist is empty.": return "pippalot-empty";
    case "TV power state is unknown.": return "power-unknown";
    case "TV power did not become stable.": return "power-unstable";
    case "TV did not report asleep.": return "sleep-not-verified";
    case "TV readiness deadline exceeded.": return "tv-deadline-exceeded";
    case "TV operation cancelled.":
    case "TV start superseded.":
    case "Presenter disconnected or stopped.":
    case "Scheduler stopped.": return "cancelled";
    default: return adbCommandFailure(error);
  }
}

export class PresenterInput {
  private enabled = false;
  private actionSequence = 0;
  private child: ChildProcessWithoutNullStreams | null = null;
  private reconnect: NodeJS.Timeout | null = null;
  private retire: (() => void) | null = null;
  private closed: Promise<void> = Promise.resolve();

  constructor(
    private readonly sshTarget: string,
    private readonly scheduler: YoutubeQueueScheduler,
    private readonly spawn: SpawnReader = spawnReader,
  ) {}

  start(): void {
    if (this.enabled || this.child) return;
    this.enabled = true;
    this.retry();
  }

  async stop(): Promise<void> {
    this.enabled = false;
    if (this.reconnect) clearTimeout(this.reconnect);
    this.reconnect = null;
    this.retire?.();
    await this.closed;
  }

  private retry(): void {
    if (!this.enabled) return;
    this.reconnect = setTimeout(() => {
      this.reconnect = null;
      this.connect();
    }, LEASE_WAIT_MS);
  }

  private connect(): void {
    if (!this.enabled || this.child) return;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawn([
        "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5",
        "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=2",
        this.sshTarget, `python3 -u -c ${shellEscape(presenterReaderSource)}`,
      ]);
    } catch {
      console.warn("Presenter SSH reader could not start; retrying.");
      this.retry();
      return;
    }
    this.child = child;
    let accepting = true;
    const lifetime = new AbortController();
    let buffered = "";
    let oversized = false;
    let pending = 0;
    let offPending = false;
    const lastAction = new Map<string, number>();
    let terminate: NodeJS.Timeout | null = null;
    let kill: NodeJS.Timeout | null = null;
    let resolveClosed: () => void = () => undefined;
    this.closed = new Promise<void>((resolve) => { resolveClosed = resolve; });
    const heartbeat = setInterval(() => {
      if (accepting && child.stdin.writable) child.stdin.write(".\n");
    }, 1_000);
    const retire = () => {
      if (!accepting) return;
      accepting = false;
      lifetime.abort();
      buffered = "";
      clearInterval(heartbeat);
      child.stdin.end();
      // EOF ends Python normally. Signals bound local SSH shutdown if it is stuck.
      terminate = setTimeout(() => child.kill("SIGTERM"), 1_000);
      kill = setTimeout(() => child.kill("SIGKILL"), 3_000);
    };
    this.retire = retire;
    const fresh = (at: number) => Math.abs(Date.now() - at) <= FRESH_MS;
    const line = (text: string) => {
      if (!accepting || !this.enabled || lifetime.signal.aborted) return;
      let value: unknown;
      try { value = JSON.parse(text); } catch { return; }
      const parsed = frameSchema.safeParse(value);
      if (!parsed.success || !fresh(parsed.data.at)) return;
      const { action, at } = parsed.data;
      const now = Date.now();
      if (now - (lastAction.get(action) ?? -Infinity) < DEBOUNCE_MS) return;
      // Reserve one coalesced Off slot independently of ordinary saturation:
      // a valid Windows press must still cancel preparations immediately.
      const off = action === "pause-tv-off";
      if (off && offPending) {
        lastAction.set(action, now);
        this.scheduler.cancelPresenterPreparation(() => accepting && this.enabled && fresh(at), lifetime.signal);
        console.info("Presenter action coalesced: action=pause-tv-off.");
        return;
      }
      if (!off && pending >= 16) return;
      lastAction.set(action, now);
      if (off) offPending = true;
      else pending += 1;
      const id = ++this.actionSequence;
      const acceptedAt = performance.now();
      console.info(`Presenter action accepted: id=${id} action=${action}.`);
      const stillValid = () => accepting && this.enabled && fresh(at);
      const report = (outcome: string, detail?: string) => {
        const durationMs = Math.max(0, Math.round(performance.now() - acceptedAt));
        const message = `Presenter action settled: id=${id} action=${action} outcome=${outcome} durationMs=${durationMs}`;
        if (detail) console.warn(`${message} reason=${detail}`);
        else console.info(message);
      };
      void this.scheduler.control(action, stillValid, lifetime.signal)
        .then((result) => {
          // Tick launch failures intentionally resolve so pending items can retry.
          // The result belongs to this control, not mutable scheduler status.
          if (result.playbackError) report("failed", `queue-playback ${failureDetail(new Error(result.playbackError))}`);
          else report(result.outcome);
        }, (error: unknown) => {
          const detail = failureDetail(error);
          const cancelled = detail === "cancelled" || detail === "command-cancelled"
            || (error instanceof TvPreparationError && error.failure === "cancelled");
          report(cancelled ? "cancelled" : "failed", detail);
        })
        .finally(() => {
          if (off) offPending = false;
          else pending -= 1;
        });
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (!accepting) return;
      // Character-wise framing bounds memory even for a stream without newlines.
      for (const character of chunk) {
        if (character === "\n") {
          if (!oversized) line(buffered);
          buffered = "";
          oversized = false;
        } else if (!oversized) {
          if (buffered.length >= MAX_FRAME) {
            buffered = "";
            oversized = true;
          } else buffered += character;
        }
      }
    });
    child.stderr.resume(); // Drain diagnostics without retaining unbounded SSH output.
    child.stdin.on("error", retire);
    child.stdout.on("end", retire);
    child.on("error", retire);
    child.on("close", () => {
      accepting = false;
      lifetime.abort();
      clearInterval(heartbeat);
      if (terminate) clearTimeout(terminate);
      if (kill) clearTimeout(kill);
      this.child = null;
      this.retire = null;
      resolveClosed();
      if (this.enabled) console.warn("Presenter SSH reader disconnected; retrying.");
      this.retry();
    });
  }
}
