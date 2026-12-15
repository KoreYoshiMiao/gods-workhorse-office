"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const projectRoot = path.resolve(__dirname, "..");
const skippedDirectories = new Set(["node_modules", "dist", "out", "release", ".git"]);
const checkedExtensions = new Set([".cjs", ".js"]);
const files = [];

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && skippedDirectories.has(entry.name)) continue;
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      walk(absolutePath);
      continue;
    }
    if (entry.isFile() && checkedExtensions.has(path.extname(entry.name).toLowerCase())) {
      files.push(absolutePath);
    }
  }
}

walk(projectRoot);
files.sort();

let failed = false;
for (const file of files) {
  const relativePath = path.relative(projectRoot, file);
  const result = spawnSync(process.execPath, ["--check", file], {
    cwd: projectRoot,
    encoding: "utf8"
  });
  if (result.status !== 0) {
    failed = true;
    process.stderr.write(`FAIL ${relativePath}\n`);
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  } else {
    process.stdout.write(`OK   ${relativePath}\n`);
  }
}

if (failed) {
  process.exitCode = 1;
} else {
  process.stdout.write(`\nChecked ${files.length} JavaScript file(s) with node --check.\n`);
}
