'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, copyFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const root = __dirname;
const { NODE_RANGE, isSupportedNode, assertSupportedNode } = require('./check-node.cjs');
const expectedRange = '>=22.23.5 <23 || >=24.22.3 <25';
const guard = 'node check-node.cjs';
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));

const accepted = ['22.23.5', '22.23.6', '22.24.0', '22.99.0', '24.22.3', '24.22.4', '24.23.0', '24.99.0'];
const rejected = [
  '20.20.0', '20.99.99', '22.23.3', '22.23.4', '23.0.0', '23.99.99',
  '24.13.0', '24.22.0', '24.22.1', '24.22.2', '25.0.0', '25.99.99', '26.0.0',
  '', '24', '24.22', 'v24.22.1', '24.22.1-rc.1', '24.22.1+build',
  '24.23.0-nightly', '22.23.4-rc.1', ' 24.22.1', '24.22.1\n',
  '24.022.1', '24.22.01', '024.22.1', '24.22.-1', '24.22.NaN',
  '24.22.9007199254740992', null, undefined, 24,
  '22.0.0', '22.22.99',
];

test('only stable patched releases in the approved major lines are admitted', () => {
  assert.equal(NODE_RANGE, expectedRange);
  for (const version of accepted) {
    assert.equal(isSupportedNode(version), true, String(version));
    assert.doesNotThrow(() => assertSupportedNode(version));
  }
  for (const version of rejected) {
    assert.equal(isSupportedNode(version), false, String(version));
    // Omitted/undefined uses the real runtime in the assertion API.
    if (version !== undefined) assert.throws(() => assertSupportedNode(version), /Required stable Node.js:.*Install a patched supported Node.js release/);
  }
});

test('manifest, root lock and normal npm lifecycle admission stay consistent', () => {
  assert.equal(manifest.engines.node, expectedRange);
  const pins = [...readFileSync(join(root, 'mise.toml'), 'utf8').matchAll(/^node = "([0-9]+\.[0-9]+\.[0-9]+)"$/gm)];
  assert.equal(pins.length, 1);
  assert.equal(pins[0][1], '24.22.3');
  assert.equal(isSupportedNode(pins[0][1]), true);
  assert.deepEqual(lock.packages[''].engines, manifest.engines);
  assert.equal(lock.packages[''].hasInstallScript, true);
  assert.equal(readFileSync(join(root, '.npmrc'), 'utf8'), 'engine-strict=true\n');
  for (const hook of ['preinstall', 'prebuild', 'prebuild:web', 'prebuild:server', 'predev:web', 'predev:server']) assert.equal(manifest.scripts[hook], guard, hook);
  assert.equal(manifest.scripts.prestart, guard);
  assert.equal(manifest.scripts['check:node'], guard);
  assert.equal(manifest.scripts['test:node'], 'node --test check-node-tests.cjs');

});

test('CLI uses the executing runtime and fails actionably without dependencies', t => {
  const directory = mkdtempSync(join(tmpdir(), 'node-policy-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const preload = join(directory, 'runtime.cjs');
  // Test-only runtime substitution; the production guard has no override path.
  writeFileSync(preload, "Object.defineProperty(process.versions, 'node', { value: process.env.NODE_POLICY_TEST_VERSION });\n");
  for (const version of [...accepted, ...rejected.filter(value => typeof value === 'string')]) {
    const result = spawnSync(process.execPath, ['--require', preload, join(root, 'check-node.cjs')], {
      cwd: directory, env: { NODE_POLICY_TEST_VERSION: version }, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, accepted.includes(version) ? 0 : 1, version + ': ' + result.stderr);
    assert.equal(result.stdout, '');
    if (accepted.includes(version)) assert.equal(result.stderr, '');
    else {
      assert.ok(result.stderr.includes(expectedRange), result.stderr);
      assert.match(result.stderr, /Install a patched supported Node.js release/);
    }
  }
});

test('npm install hook, build, start and dev admission reject before application code', t => {
  const directory = mkdtempSync(join(tmpdir(), 'node-policy-npm-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  copyFileSync(join(root, 'check-node.cjs'), join(directory, 'check-node.cjs'));
  mkdirSync(join(directory, 'dist/src'), { recursive: true });
  copyFileSync(join(root, 'check-node.cjs'), join(directory, 'dist/src/check-node.cjs'));
  writeFileSync(join(directory, 'npm-user-config'), '');
  const commands = ['preinstall', 'build', 'start', 'dev', 'build:web', 'build:server', 'dev:web', 'dev:server', 'deploy', 'deploy:rollback']
    .filter(name => Object.hasOwn(manifest.scripts, name));
  const scripts = { ...manifest.scripts };
  // Never run an actual app, install, compiler or deployment, even if a hook regresses.
  for (const name of commands) if (name !== 'preinstall') scripts[name] = `node -e "console.log('SYNTHETIC_APPLICATION_REACHED')"`;
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'node-policy-fixture', private: true, scripts }));
  const preload = join(directory, 'runtime.cjs');
  writeFileSync(preload, "Object.defineProperty(process.versions, 'node', { value: process.env.NODE_POLICY_TEST_VERSION });\n");
  for (const version of ['22.23.4', '22.23.5', '24.22.2', '24.22.3']) for (const command of commands) {
    const result = spawnSync('npm', ['run', command], {
      cwd: directory, encoding: 'utf8', timeout: 10000,
      env: { PATH: process.env.PATH, HOME: directory, TMPDIR: directory,
        NPM_CONFIG_USERCONFIG: join(directory, 'npm-user-config'), NPM_CONFIG_GLOBALCONFIG: '/dev/null',
        NPM_CONFIG_UPDATE_NOTIFIER: 'false',
        NODE_OPTIONS: `--require=${preload}`, NODE_POLICY_TEST_VERSION: version },
    });
    assert.equal(result.error, undefined);
    const supported = accepted.includes(version);
    assert.equal(result.status, supported ? 0 : 1, version + ' ' + command + ': ' + result.stderr);
    if (!supported) {
      assert.match(result.stderr, /Install a patched supported Node.js release/);
      assert.ok(!result.stdout.includes('SYNTHETIC_APPLICATION_REACHED'), command);
    } else if (command !== 'preinstall') assert.ok(result.stdout.includes('SYNTHETIC_APPLICATION_REACHED'), command);
  }
});
