import { execFile } from "node:child_process";
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const exec = promisify(execFile);
const roots: string[] = [];
const volume = "/mnt/HC_Volume_105934557";
const uuid = "a0064c9a-56c2-48f2-8485-173347749e77";
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "dependency-storage-"));
  roots.push(root);
  for (const dir of ["scripts", "bin", "home/.local/bin", "runtime/bin"]) {
    await mkdir(path.join(root, dir), { recursive: true });
  }
  await copyFile("scripts/with-node.sh", path.join(root, "scripts/with-node.sh"));
  await writeFile(path.join(root, "mise.toml"), '[tools]\nnode = "24.22.3"\n');
  async function executable(name: string, body: string) {
    const file = path.join(root, name);
    await writeFile(file, `#!/bin/bash\nset -eu\n${body}\n`);
    await chmod(file, 0o755);
  }
  await executable("bin/id", 'echo "$FAKE_USER"');
  await executable("bin/findmnt", 'printf "%s\\n" "$*" >> "$MOUNT_LOG"; echo "$FAKE_UUID"');
  await executable("home/.local/bin/mise", 'printf "%s\\n" "$*" >> "$MISE_LOG"; [[ "$FAKE_MISSING" != 1 ]]; echo "$FAKE_RUNTIME"');
  const record = 'printf "args=%s\\nargc=%s\\ncwd=%s\\ncache=%s\\nupper=%s\\nnode=%s\\nauto=%s\\n" "$*" "$#" "$PWD" "$npm_config_cache" "${NPM_CONFIG_CACHE-unset}" "$(command -v node)" "$MISE_AUTO_INSTALL" > "$APP_LOG"';
  await executable("runtime/bin/node", `if [[ "\${1:-}" == --version ]]; then echo "$FAKE_VERSION"; else ${record}; fi`);
  await executable("runtime/bin/npm", record);
  // A host fallback would be observable without running any real application.
  await executable("bin/node", 'echo FALLBACK > "$APP_LOG"');
  const env = {
    PATH: `${root}/bin:/usr/bin:/bin`, HOME: `${root}/home`,
    FAKE_USER: "devops", FAKE_UUID: uuid, FAKE_RUNTIME: `${root}/runtime`, FAKE_VERSION: "v24.22.3", FAKE_MISSING: "0",
    APP_LOG: `${root}/app.log`, MISE_LOG: `${root}/mise.log`, MOUNT_LOG: `${root}/mount.log`,
    NPM_CONFIG_CACHE: "/caller-cache", npm_config_cache: "/other-caller-cache",
    MISE_AUTO_INSTALL: "1",
  };
  return {
    root, env,
    run: (args = ["npm", "run", "check"], overrides = {}) => exec("/bin/bash", [`${root}/scripts/with-node.sh`, ...args], {
      cwd: "/", env: { ...env, ...overrides }, timeout: 5000,
    }),
    app: () => readFile(env.APP_LOG, "utf8"),
    noApp: () => expect(access(env.APP_LOG)).rejects.toMatchObject({ code: "ENOENT" }),
  };
}

describe("volume-backed project runtime", () => {
  it("uses the exact installed pin, project cwd and volume npm cache without loading mise hooks", async () => {
    const f = await fixture();
    await f.run();
    expect(await readFile(f.env.MOUNT_LOG, "utf8")).toBe(`--mountpoint ${volume} -rn -o UUID\n`);
    expect(await readFile(f.env.MISE_LOG, "utf8")).toBe("--no-config where node@24.22.3\n");
    expect(await f.app()).toBe(`args=run check\nargc=2\ncwd=${f.root}\ncache=${volume}/workspace/cache/npm\nupper=unset\nnode=${f.root}/runtime/bin/node\nauto=0\n`);
  });

  it("rejects other users before mixing cache ownership", async () => {
    const f = await fixture();
    await expect(f.run(undefined, { FAKE_USER: "root" })).rejects.toMatchObject({ stderr: expect.stringContaining("Run as devops") });
    await f.noApp();
    await expect(access(f.env.MOUNT_LOG)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["", "different-filesystem"])("rejects an absent/wrong volume (%s) before runtime lookup or cache writes", async (mounted) => {
    const f = await fixture();
    await expect(f.run(undefined, { FAKE_UUID: mounted })).rejects.toMatchObject({ stderr: expect.stringContaining("Expected data volume is not mounted") });
    await f.noApp();
    await expect(access(f.env.MISE_LOG)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails without mise instead of using the host node", async () => {
    const f = await fixture();
    await rm(`${f.root}/home/.local/bin/mise`);
    await expect(f.run()).rejects.toMatchObject({ stderr: expect.stringContaining("runtime setup needs approval") });
    await f.noApp();
  });

  it("fails for an uninstalled pin without installing or using PATH fallback", async () => {
    const f = await fixture();
    await expect(f.run(undefined, { FAKE_MISSING: "1" })).rejects.toMatchObject({ stderr: expect.stringContaining("is not installed in mise") });
    expect(await readFile(f.env.MISE_LOG, "utf8")).toBe("--no-config where node@24.22.3\n");
    await f.noApp();
  });

  it.each(["node", "npm"])("rejects an incomplete installation missing %s", async (binary) => {
    const f = await fixture();
    await rm(`${f.root}/runtime/bin/${binary}`);
    await expect(f.run()).rejects.toMatchObject({ stderr: expect.stringContaining("Incomplete mise Node") });
    await f.noApp();
  });

  it("rejects a failed mount query even if it printed the expected UUID", async () => {
    const f = await fixture();
    await writeFile(`${f.root}/bin/findmnt`, '#!/bin/bash\necho "$FAKE_UUID"\nexit 1\n');
    await expect(f.run()).rejects.toMatchObject({ stderr: expect.stringContaining("Cannot verify the data volume") });
    await f.noApp();
  });

  it("rejects a failed Node version query even if it printed the expected version", async () => {
    const f = await fixture();
    await writeFile(`${f.root}/runtime/bin/node`, '#!/bin/bash\necho "$FAKE_VERSION"\nexit 1\n');
    await expect(f.run()).rejects.toMatchObject({ stderr: expect.stringContaining("Node version check failed") });
    await f.noApp();
  });

  it("checks the installed executable's exact version", async () => {
    const f = await fixture();
    await expect(f.run(undefined, { FAKE_VERSION: "v24.22.2" })).rejects.toMatchObject({ stderr: expect.stringContaining("does not match mise.toml") });
    await f.noApp();
  });

  it.each(['node = "24"\n', 'node = "24.22.3"\nnode = "24.22.1"\n'])("rejects a missing/nonunique exact pin", async (pin) => {
    const f = await fixture();
    await writeFile(`${f.root}/mise.toml`, `[tools]\n${pin}`);
    await expect(f.run()).rejects.toMatchObject({ stderr: expect.stringContaining("Expected one exact Node version") });
    await f.noApp();
  });

  it("passes node arguments without invoking npm or a shell command string", async () => {
    const f = await fixture();
    await f.run(["node", "script with spaces.js", "--flag"]);
    expect(await f.app()).toContain("args=script with spaces.js --flag\nargc=2\n");
  });

  it("keeps service ownership/restart policy and requires the volume before guarded startup", async () => {
    const unit = await readFile("deploy/systemd/show-manager.service", "utf8");
    expect(unit).toContain(`RequiresMountsFor=${volume}\nAssertPathIsMountPoint=${volume}\n`);
    expect(unit).toContain("ExecStart=/usr/local/lib/show-manager/with-node.sh node /home/devops/workspace/projects/show-manager/dist/server/src/main.js\n");
    for (const line of ["User=devops", "Group=devops", "Restart=always", "RestartSec=3", "TimeoutStopSec=20", "WantedBy=multi-user.target"]) {
      expect(unit.split("\n")).toContain(line);
    }
    const installer = await readFile("scripts/install-systemd-dev.sh", "utf8");
    expect(installer).toContain('scripts/with-node.sh scripts/show-manager-ops.py "$TOOLS/"');
    expect(installer).not.toContain("npm ci");
    expect(installer).not.toContain("npm run build");
    expect(installer).not.toContain("systemctl restart");
  });
});
