import { execFile } from "node:child_process";
import { mkdir, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { RASP_ACTIVE_ROOT } from "../server/src/config";
import { RaspController, parseRemoteStatus } from "../server/src/services/rasp-controller";
import type { CommandRunner } from "../server/src/services/run-command";
import { ShowStateStore } from "../server/src/services/show-state-store";
import { makeConfig, makeTempPaths } from "./test-helpers";

const exec = promisify(execFile);

describe("RaspController", () => {
  it("shows the login QR code on the dedicated display console", async ({ onTestFinished }) => {
    const paths = await makeTempPaths();
    onTestFinished(() => rm(paths.root, { recursive: true, force: true }));
    const run = vi.fn<CommandRunner>().mockResolvedValue({ stdout: "", stderr: "" });
    const controller = new RaspController(makeConfig(), paths, new ShowStateStore(paths), run);

    await controller.showQrCode("HTTPS://EXAMPLE.TEST/QR");

    expect(run).toHaveBeenLastCalledWith("ssh", ["rasp", expect.stringContaining("openvt -f -s -w -c 2 -- mpv")]);
  });

  it("parses status output", () => {
    const legacy = parseRemoteStatus("state=running release=apply-1 pid=123 log=/tmp/player.log");
    expect(legacy).not.toHaveProperty("verifiedReleaseId");
    expect(legacy).toMatchObject({
      state: "running",
      activeReleaseId: "apply-1",
      pid: 123,
    });
  });

  it.each(["", "0", "-1", "1.5", "1e2", "0x10", "9007199254740992", "12 pid=34"])("does not report a running player for invalid PID %j", (pid) => {
    expect(parseRemoteStatus("state=running release=apply-1 pid=" + pid)).toMatchObject({ state: "unknown", pid: null });
  });

  it("does not relink or start the candidate after a failed stop", async () => {
    const paths = await makeTempPaths();
    onTestFinished(() => rm(paths.root, { recursive: true, force: true }));
    const remoteRoot = `${paths.root}/pi`;
    const previous = `${remoteRoot}/releases/old`;
    const incoming = `${remoteRoot}/releases/.incoming-apply-1`;
    await mkdir(previous, { recursive: true });
    await mkdir(incoming);
    await symlink(previous, `${remoteRoot}/active`);
    await writeFile(`${previous}/run-show.sh`, "#!/bin/bash\nif [[ $1 == stop ]]; then exit 42; fi\nexit 1\n", { mode: 0o755 });
    await writeFile(`${incoming}/run-show.sh`, "#!/bin/bash\necho 'state=running release=apply-1 pid=123 verified=apply-1'\n", { mode: 0o755 });
    const run = vi.fn<CommandRunner>(async (command, args) => {
      if (command === "scp") return { stdout: "", stderr: "" };
      if (args.at(-1) === "status") return { stdout: "state=running release=old pid=123", stderr: "" };
      const shell = args.at(-1) ?? "";
      if (!shell.includes("ln -sfn ")) return { stdout: "", stderr: "" };
      // Execute the actual switch chain against synthetic scripts in the temporary tree.
      return exec("bash", ["-c", shell.replace(/^bash -lc /, "bash -c ").replaceAll(RASP_ACTIVE_ROOT, remoteRoot)], { timeout: 1_000 });
    });
    const store = new ShowStateStore(paths);
    const controller = new RaspController(makeConfig(paths.root), paths, store, run);
    const result = await controller.applyBundle({ applyId: "apply-1", applyDir: "/tmp/bundle", mediaDir: "/tmp/bundle/media", playlistPath: "/tmp/bundle/playlist.txt", launchScriptPath: "/tmp/bundle/launch-player.sh", runScriptPath: "/tmp/bundle/run-show.sh", draftHash: "hash" });
    await expect(readlink(`${remoteRoot}/active`)).resolves.toBe(previous);
    expect(result).toMatchObject({ outcome: { kind: "unverified", releaseId: "apply-1" }, observation: { activeReleaseId: "old" } });
    expect(run).toHaveBeenCalledTimes(5);
    await expect(store.getLastApplied()).resolves.toBeNull();
  });

  it("constructs ssh and scp commands", async () => {
    const paths = await makeTempPaths();
    onTestFinished(() => rm(paths.root, { recursive: true, force: true }));
    const config = makeConfig(paths.root);
    const store = new ShowStateStore(paths);
    const run = vi.fn(async (_command: string, _args: string[]) => ({ stdout: "state=running release=apply-1 pid=123 log=/tmp/player.log verified=apply-1", stderr: "" }));
    const controller = new RaspController(config, paths, store, run);
    await expect(controller.applyBundle({ applyId: "apply-1", applyDir: "/tmp/bundle", mediaDir: "/tmp/bundle/media", playlistPath: "/tmp/bundle/playlist.txt", launchScriptPath: "/tmp/bundle/launch-player.sh", runScriptPath: "/tmp/bundle/run-show.sh", draftHash: "hash" })).resolves.toMatchObject({ outcome: { kind: "applied", releaseId: "apply-1" } });
    expect(run).toHaveBeenCalledTimes(4);
    expect(run).toHaveBeenCalledWith("scp", ["-r", "/tmp/bundle/.", "rasp:/home/pi/show-player/releases/.incoming-apply-1/"]);
    expect(run).toHaveBeenCalledWith(
      "ssh",
      expect.arrayContaining([
        "rasp",
        expect.stringContaining("NR > 3"),
      ]),
    );
  });
});
