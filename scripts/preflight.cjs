#!/usr/bin/env node
// Runs before dependencies are installed, including on unsupported Node majors.
"use strict";

const MIN_NODE_MAJOR = 24;
const MAX_NODE_MAJOR = 25;

function checkNodeVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  const major = match ? Number(match[1]) : Number.NaN;
  if (!match || major < MIN_NODE_MAJOR || major > MAX_NODE_MAJOR) {
    return {
      ok: false,
      message: `Node.js ${MIN_NODE_MAJOR}.x–${MAX_NODE_MAJOR}.x is required (found ${version}). Install Node 24 LTS or Node 25, then run: corepack enable && pnpm install --frozen-lockfile`,
    };
  }
  return {
    ok: true,
    message: `Node.js ${version} satisfies the ${MIN_NODE_MAJOR}.x–${MAX_NODE_MAJOR}.x requirement.`,
  };
}

if (require.main === module) {
  const result = checkNodeVersion(process.version);
  (result.ok ? process.stdout : process.stderr).write(result.message + "\n");
  if (!result.ok) process.exitCode = 1;
}
module.exports = { checkNodeVersion };
