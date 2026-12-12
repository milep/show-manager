import { execFile } from "node:child_process";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { RASP_ACTIVE_ROOT } from "../server/src/config";
import { parseRemoteStatus } from "../server/src/services/rasp-controller";
import { PlaylistBundleService } from "../server/src/services/playlist-bundle";
import { ShowStateStore } from "../server/src/services/show-state-store";
import { makeDraft, makeTempPaths } from "./test-helpers";

const exec = promisify(execFile);

describe("PlaylistBundleService", () => {
  it("builds ordered playlist entries without buffering still-image presentation", async ({ onTestFinished }) => {
    const paths = await makeTempPaths();
    onTestFinished(() => rm(paths.root, { recursive: true, force: true }));
    const store = new ShowStateStore(paths);
    const imagePath = `${paths.uploadsDir}/image-1`;
    const videoPath = `${paths.uploadsDir}/video-1`;
    await writeFile(`${imagePath}.jpg`, "img");
    await writeFile(`${videoPath}.mp4`, "vid");
    await store.saveLibrary({
      items: [
        { id: "video-1", kind: "video", originalFilename: "clip.mp4", extension: ".mp4", mimeType: "video/mp4", uploadedAt: new Date().toISOString(), sourcePath: `${videoPath}.mp4`, thumbnailPath: `${videoPath}.jpg`, thumbnailUrl: "/media/video-1/thumb.jpg", durationSeconds: 3, width: 1920, height: 1080 },
        { id: "image-1", kind: "image", originalFilename: "frame.jpg", extension: ".jpg", mimeType: "image/jpeg", uploadedAt: new Date().toISOString(), sourcePath: `${imagePath}.jpg`, thumbnailPath: `${imagePath}.jpg`, thumbnailUrl: "/media/image-1/thumb.jpg", durationSeconds: null, width: 800, height: 600 },
      ],
    });
    const bundleService = new PlaylistBundleService(paths);
    const bundle = await bundleService.build(
      makeDraft({
        playlist: [
          { id: "item-1", sourceMediaId: "video-1" },
          { id: "item-2", sourceMediaId: "image-1" },
        ],
      }),
      await store.getLibrary(),
    );

    const playlist = await readFile(bundle.playlistPath, "utf8");
    const launchScript = await readFile(bundle.launchScriptPath, "utf8");
    const script = await readFile(bundle.runScriptPath, "utf8");
    expect(playlist.trim().split("\n")).toEqual(["media/001-video-1.mp4", "media/001-video-1.mp4", "media/002-image-1.jpg"]);
    expect(launchScript).toContain("exec openvt -f -s -w -c 1 -- mpv --fs --no-terminal");
    expect(launchScript).not.toContain("nohup");
    expect(launchScript).toContain("--swapchain-depth=1");
    expect(script).toContain('sudo systemctl start "$PLAYER_SERVICE"');
    expect(script).toContain('sudo systemctl stop "$PLAYER_SERVICE"');
    expect(script).toContain('sudo systemctl restart "$PLAYER_SERVICE"');
    expect(script).toContain('systemctl is-active "$PLAYER_SERVICE"');
  });

  it("verifies only the exact candidate playlist argument in the systemd MainPID", async ({ onTestFinished }) => {
    const paths = await makeTempPaths();
    onTestFinished(() => rm(paths.root, { recursive: true, force: true }));
    const bundle = await new PlaylistBundleService(paths).build(makeDraft(), { items: [] });
    const root = `${paths.root}/pi`;
    const bin = `${paths.root}/bin`;
    const proc = `${paths.root}/proc`;
    const release = `${root}/releases/${bundle.applyId}`;
    const cmdline = `${proc}/123/cmdline`;
    const argv = `${paths.root}/launch-argv`;
    await mkdir(release, { recursive: true });
    await mkdir(`${proc}/123`, { recursive: true });
    await mkdir(bin);
    await symlink(release, `${root}/active`);
    await writeFile(`${bin}/openvt`, '#!/bin/bash\nprintf "%s\\0" "$0" "$@" > "$TEST_ARGV"\n', { mode: 0o755 });
    await writeFile(`${bin}/systemctl`, '#!/bin/bash\ncase "$1" in is-active) echo active ;; show) echo 123 ;; *) exit 1 ;; esac\n', { mode: 0o755 });
    // Redirect only the generated absolute paths. No real service or /proc access.
    const launch = (await readFile(bundle.launchScriptPath, "utf8")).replaceAll(RASP_ACTIVE_ROOT, root);
    const status = (await readFile(bundle.runScriptPath, "utf8")).replaceAll(RASP_ACTIVE_ROOT, root).replaceAll("/proc/", proc + "/");
    await writeFile(`${release}/launch-player.sh`, launch);
    await writeFile(`${release}/run-show.sh`, status);
    const options = { env: { PATH: bin + ":/usr/bin:/bin", TEST_ARGV: argv }, timeout: 1_000 };
    await exec("bash", [`${root}/active/launch-player.sh`], options);
    const candidateArg = `--playlist=${release}/playlist.txt`;
    const launchArgs = await readFile(argv, "utf8");
    expect(launchArgs.split("\0")).toContain(candidateArg);

    const probe = async () => parseRemoteStatus((await exec("bash", [`${root}/active/run-show.sh`, "status"], options)).stdout);
    const observed = {
      state: "running", activeReleaseId: bundle.applyId, pid: 123,
      sampledAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
    };
    const missing = await probe();
    expect(missing).toMatchObject(observed);
    expect(missing).not.toHaveProperty("verifiedReleaseId");
    for (const arg of [`--playlist=${root}/releases/old/playlist.txt`, `--playlist=${root}/active/playlist.txt`, candidateArg + ".bak", "prefix=" + candidateArg]) {
      await writeFile(cmdline, `openvt\0mpv\0${arg}\0`);
      const mismatched = await probe();
      expect(mismatched).toMatchObject(observed);
      expect(mismatched).not.toHaveProperty("verifiedReleaseId");
    }
    await writeFile(cmdline, launchArgs);
    await expect(probe()).resolves.toMatchObject({ ...observed, verifiedReleaseId: bundle.applyId });
  });
});
