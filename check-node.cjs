// Keep this dependency-free: npm runs it before dependencies are available.
'use strict';

const minimums = [[22, 23, 5], [24, 22, 3]];
const NODE_RANGE = minimums.map(([major, minor, patch]) => `>=${major}.${minor}.${patch} <${major + 1}`).join(' || ');

function isSupportedNode(version) {
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) return false;
  const [major, minor, patch] = version.split('.').map(Number);
  return [major, minor, patch].every(Number.isSafeInteger) && minimums.some(([allowedMajor, minMinor, minPatch]) =>
    major === allowedMajor && (minor > minMinor || minor === minMinor && patch >= minPatch));
}

function assertSupportedNode(version = process.versions.node) {
  if (!isSupportedNode(version)) {
    throw new Error(`Unsupported Node.js ${version}. Required stable Node.js: ${NODE_RANGE}. Install a patched supported Node.js release, then rerun this command.`);
  }
}

module.exports = { NODE_RANGE, isSupportedNode, assertSupportedNode };

if (require.main === module) {
  try { assertSupportedNode(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
