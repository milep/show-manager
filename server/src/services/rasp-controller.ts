import { appendFile, writeFile } from "node:fs/promises";
import { remoteStatusSchema, type ApplyOutcome, type LastApplied, type RemoteStatus } from "../../../shared/show-schema.js";
import { RASP_ACTIVE_ROOT, RASP_PLAYER_VT, RASP_RELEASES_TO_KEEP, type ShowManagerConfig } from "../config.js";
import type { DataRootPaths } from "./data-root.js";
import type { BuiltBundle } from "./playlist-bundle.js";
import { renderQrGif } from "./qr-code.js";
import { runCommand, type CommandResult, type CommandRunner } from "./run-command.js";
import type { ShowStateStore } from "./show-state-store.js";

function shellEscape(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function regexEscape(value: string): string {
  return value.replace(/[\\.^$*+?()[\]{}|]/g, "\\$&");
}

const STATUS_TIMEOUT_MS = 5_000;

export type ApplyAttempt = { outcome: ApplyOutcome; observation: RemoteStatus | null };

export function parseRemoteStatus(output: string): RemoteStatus {
  const detail = output.trim() || null;
  const checkedAt = new Date().toISOString();
  // One status line only. A second line could report a conflicting release or PID.
  const match = detail?.match(/^state=(running|stopped|error) release=([^\s=]+) pid=([0-9]*)(?: log=([^\s=]+))?(?: verified=([^\s=]+))?(?: sampled=([^\s=]+))?$/);
  if (match?.[2]) {
    const [, state, , pidText, logPath, verifiedReleaseId, sampleText] = match;
    const release = match[2];
    const pid = Number(pidText);
    const sample = remoteStatusSchema.shape.sampledAt.safeParse(sampleText);
    const observation = {
      activeReleaseId: release, logPath: logPath ?? null, checkedAt, detail,
      ...(sample.success && sample.data ? { sampledAt: sample.data } : {}),
    };
    if (state === "running" && Number.isSafeInteger(pid) && pid > 0) {
      return {
        ...observation, state, pid,
        ...(verifiedReleaseId === release ? { verifiedReleaseId } : {}),
      };
    }
    if ((state === "stopped" || state === "error") && pidText === "") {
      return { ...observation, state, pid: null };
    }
  }
  return { state: "unknown", activeReleaseId: null, pid: null, logPath: null, checkedAt, detail };
}

function isCandidateRunning(status: RemoteStatus, applyId: string): boolean {
  return status.state === "running" && status.activeReleaseId === applyId && status.verifiedReleaseId === applyId
    && status.pid !== null && Number.isSafeInteger(status.pid) && status.pid > 0;
}

export class RaspController {
  constructor(
    private readonly config: ShowManagerConfig,
    private readonly paths: DataRootPaths,
    private readonly store: ShowStateStore,
    private readonly run: CommandRunner = runCommand,
  ) {}

  private runRemoteShell(script: string) {
    return this.run("ssh", [this.config.raspSshTarget, `bash -lc ${shellEscape(script)}`]);
  }

  private playerPidFile() {
    return `${RASP_ACTIVE_ROOT}/player.pid`;
  }

  private playerLogFile() {
    return `${RASP_ACTIVE_ROOT}/player.log`;
  }

  private remoteQrPath() {
    return `${RASP_ACTIVE_ROOT}/qr-login.gif`;
  }

  private stopRemotePlayersScript() {
    const rootPattern = regexEscape(RASP_ACTIVE_ROOT);
    return `sudo pkill -f ${shellEscape(`[m]pv .*${rootPattern}`)} || true; sudo pkill -f ${shellEscape(`[o]penvt .*${rootPattern}`)} || true; rm -f ${shellEscape(this.playerPidFile())}`;
  }

  async status(): Promise<RemoteStatus> {
    try {
      const result = await this.run("ssh", [this.config.raspSshTarget, `${RASP_ACTIVE_ROOT}/active/run-show.sh`, "status"], { timeoutMs: STATUS_TIMEOUT_MS });
      return parseRemoteStatus(result.stdout);
    } catch (error) {
      return {
        state: "unknown",
        activeReleaseId: null,
        pid: null,
        logPath: null,
        checkedAt: new Date().toISOString(),
        detail: error instanceof Error ? error.message : "status failed",
      };
    }
  }

  async showQrCode(url: string) {
    const remoteQrPath = this.remoteQrPath();
    const activeRunScript = `${RASP_ACTIVE_ROOT}/active/run-show.sh`;
    await writeFile(this.paths.qrImageFile, renderQrGif(url));
    await this.runRemoteShell(`mkdir -p ${shellEscape(RASP_ACTIVE_ROOT)}`);
    await this.run("scp", [this.paths.qrImageFile, `${this.config.raspSshTarget}:${remoteQrPath}`]);
    await this.runRemoteShell(`if [[ -x ${shellEscape(activeRunScript)} ]]; then ${shellEscape(activeRunScript)} stop || true; fi; ${this.stopRemotePlayersScript()}`);
    await this.runRemoteShell(
      `sudo rm -f ${shellEscape(this.playerLogFile())} ${shellEscape(this.playerPidFile())}; touch ${shellEscape(this.playerLogFile())}; nohup sudo openvt -f -s -w -c ${RASP_PLAYER_VT} -- mpv --fs --no-terminal --really-quiet --loop-file=inf --image-display-duration=inf ${shellEscape(remoteQrPath)} >> ${shellEscape(this.playerLogFile())} 2>&1 & echo $! > ${shellEscape(this.playerPidFile())}`,
    );
  }

  async hideQrCode() {
    const activeRunScript = `${RASP_ACTIVE_ROOT}/active/run-show.sh`;
    await this.runRemoteShell(this.stopRemotePlayersScript());
    await this.runRemoteShell(`if [[ -x ${shellEscape(activeRunScript)} ]]; then ${shellEscape(activeRunScript)} start; fi`);
  }

  async applyBundle(bundle: BuiltBundle): Promise<ApplyAttempt> {
    const releasesRoot = `${RASP_ACTIVE_ROOT}/releases`;
    const incomingRoot = `${releasesRoot}/.incoming-${bundle.applyId}`;
    const activeRunScript = `${RASP_ACTIVE_ROOT}/active/run-show.sh`;
    const nextReleaseRoot = `${releasesRoot}/${bundle.applyId}`;
    try {
      await this.runRemoteShell(`mkdir -p ${shellEscape(releasesRoot)} ${shellEscape(RASP_ACTIVE_ROOT)}`);
      await this.runRemoteShell(`rm -rf ${shellEscape(incomingRoot)} && mkdir -p ${shellEscape(incomingRoot)}`);
    } catch (error) {
      console.error("show apply staging failed", error);
      return { outcome: { kind: "failed-before-activation", step: "staging" }, observation: null };
    }
    let scpResult: CommandResult;
    try {
      scpResult = await this.run("scp", ["-r", `${bundle.applyDir}/.`, `${this.config.raspSshTarget}:${incomingRoot}/`]);
    } catch (error) {
      console.error("show apply transfer failed", error);
      return { outcome: { kind: "failed-before-activation", step: "transfer" }, observation: null };
    }
    const pruneCommand = `find ${shellEscape(releasesRoot)} -mindepth 1 -maxdepth 1 -type d -printf '%f\\n' | sort -r | awk 'NR > ${RASP_RELEASES_TO_KEEP} { print }' | while IFS= read -r old_release; do [[ -n "$old_release" ]] || continue; rm -rf ${shellEscape(`${releasesRoot}/`)}"$old_release"; done`;
    let switchResult: CommandResult | undefined;
    let receipt: RemoteStatus | undefined;
    try {
      switchResult = await this.runRemoteShell(
        `if [[ -x ${shellEscape(activeRunScript)} ]]; then ${shellEscape(activeRunScript)} stop; fi && rm -rf ${shellEscape(nextReleaseRoot)} && mv ${shellEscape(incomingRoot)} ${shellEscape(nextReleaseRoot)} && ln -sfn ${shellEscape(nextReleaseRoot)} ${shellEscape(`${RASP_ACTIVE_ROOT}/active`)} && ${shellEscape(activeRunScript)} start && ${pruneCommand}`,
      );
      // The stop script can print its own notice before the start receipt.
      receipt = parseRemoteStatus(switchResult.stdout.trim().replace(/^stopped\r?\n/, ""));
    } catch (error) {
      console.warn("show apply lost activation receipt", bundle.applyId, error);
    }

    let observation: RemoteStatus | null = null;
    let remoteStatus: RemoteStatus;
    if (receipt && isCandidateRunning(receipt, bundle.applyId)) {
      remoteStatus = receipt;
    } else {
      if (receipt) console.warn("show apply invalid activation receipt", bundle.applyId);
      // A failed SSH command can still change playback. Only read status now.
      observation = await this.status();
      if (!isCandidateRunning(observation, bundle.applyId)) {
        return { outcome: { kind: "unverified", releaseId: bundle.applyId }, observation };
      }
      remoteStatus = observation;
    }
    const lastApplied: LastApplied = {
      applyId: bundle.applyId,
      draftHash: bundle.draftHash,
      appliedAt: new Date().toISOString(),
      remoteStatus,
      stderr: [scpResult.stderr.trim(), switchResult?.stderr.trim()].filter(Boolean).join("\n") || null,
    };
    try {
      await this.store.saveLastApplied(lastApplied);
    } catch (error) {
      console.error("show apply record save failed", bundle.applyId, error);
      return { outcome: { kind: "local-record-failed", releaseId: bundle.applyId, step: "record" }, observation };
    }
    try {
      await appendFile(this.paths.applyHistoryFile, `${JSON.stringify(lastApplied)}\n`, "utf8");
    } catch (error) {
      console.error("show apply history append failed", bundle.applyId, error);
      return { outcome: { kind: "local-record-failed", releaseId: bundle.applyId, step: "history" }, observation };
    }
    return { outcome: { kind: "applied", releaseId: bundle.applyId }, observation };
  }
}
