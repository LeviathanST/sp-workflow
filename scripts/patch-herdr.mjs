#!/usr/bin/env node
// Patch (or unpatch) herdr config idempotently: bind alt-s to the sp-task
// panel, add the hidden sp-task column to a layout, or remove them again.
//
// Usage:
//   node patch-herdr.mjs keys            <keys.json>
//   node patch-herdr.mjs layout          <layout.json>
//   node patch-herdr.mjs keys-remove     <keys.json>
//   node patch-herdr.mjs layout-remove   <layout.json>
//
// Exit codes: 0 changed or already in the wanted state, 3 skipped (manual
// step needed), 1 error.
// SP_WORKFLOW_BACKUP_DIR: if set, the original file is copied there before writing.

import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const [command, file] = process.argv.slice(2);
const backupDir = process.env.SP_WORKFLOW_BACKUP_DIR || "";

const log = (message) => console.log(message);
const skip = (message) => {
  console.log(message);
  process.exit(3);
};
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

if (!command || !file) {
  fail("usage: patch-herdr.mjs keys|layout|keys-remove|layout-remove <file>");
}

const readJson = () => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    fail(`Cannot read JSON ${file}: ${error.message}`);
  }
};

const writeJson = (data) => {
  if (backupDir) {
    mkdirSync(backupDir, { recursive: true });
    copyFileSync(file, join(backupDir, `${command}-${basename(file)}`));
  }
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  renameSync(tmp, file);
};

const hasSpTaskColumn = (node) => {
  if (!node || typeof node !== "object") return false;
  if (node.id === "sp-task") return true;
  if (node.content && node.content.mod === "sp-task") return true;
  if (Array.isArray(node.children)) return node.children.some(hasSpTaskColumn);
  return false;
};

const findSheet = (node) => {
  if (!node || typeof node !== "object") return null;
  if (
    node.id === "sheet" &&
    Array.isArray(node.children) &&
    node.children.some((child) => child && child.id === "main")
  ) {
    return node;
  }
  for (const child of node.children || []) {
    const found = findSheet(child);
    if (found) return found;
  }
  return null;
};

if (command === "keys") {
  const data = readJson();
  if (!data || typeof data !== "object" || !data.global || typeof data.global !== "object") {
    fail(`No "global" keymap in ${file}`);
  }
  const bound = Object.values(data.global).includes("layout.toggle:sp-task");
  if (bound) {
    log(`keys: sp-task toggle already bound in ${file}`);
    process.exit(0);
  }
  if (data.global["alt-s"] !== undefined) {
    skip(
      `keys: alt-s is already used by ${JSON.stringify(data.global["alt-s"])} in ${file}; bind layout.toggle:sp-task manually in herdr`,
    );
  }
  data.global["alt-s"] = "layout.toggle:sp-task";
  writeJson(data);
  log(`keys: added alt-s -> layout.toggle:sp-task in ${file}`);
  process.exit(0);
}

const filterSpTaskColumn = (node) => {
  let removed = false;
  if (!node || typeof node !== "object") return removed;
  if (Array.isArray(node.children)) {
    const kept = [];
    for (const child of node.children) {
      if (child && (child.id === "sp-task" || (child.content && child.content.mod === "sp-task"))) {
        removed = true;
        continue;
      }
      if (filterSpTaskColumn(child)) removed = true;
      kept.push(child);
    }
    node.children = kept;
  }
  return removed;
};

if (command === "keys-remove") {
  const data = readJson();
  if (!data || typeof data !== "object" || !data.global || typeof data.global !== "object") {
    fail(`No "global" keymap in ${file}`);
  }
  const keys = Object.keys(data.global).filter(
    (key) => data.global[key] === "layout.toggle:sp-task",
  );
  if (!keys.length) {
    log(`keys: no layout.toggle:sp-task binding in ${file}`);
    process.exit(0);
  }
  for (const key of keys) delete data.global[key];
  writeJson(data);
  log(`keys: removed ${keys.join(", ")} (layout.toggle:sp-task) from ${file}`);
  process.exit(0);
}

if (command === "layout-remove") {
  const data = readJson();
  if (!filterSpTaskColumn(data)) {
    log(`layout: no sp-task column in ${file}`);
    process.exit(0);
  }
  writeJson(data);
  log(`layout: removed sp-task column from ${file}`);
  process.exit(0);
}

if (command === "layout") {
  const data = readJson();
  if (hasSpTaskColumn(data)) {
    log(`layout: sp-task column already present in ${file}`);
    process.exit(0);
  }
  const sheet = findSheet(data);
  if (!sheet) {
    skip(
      `layout: no sheet/main node in ${file}; add herdr/patches/sp-task-column.json beside "main" manually`,
    );
  }
  const column = {
    id: "sp-task",
    type: "column",
    children: [
      {
        id: "sp-task-body",
        type: "block",
        content: { mod: "sp-task" },
      },
    ],
    size: { px: 320 },
    min: 240,
    max: 560,
    hidden: true,
  };
  const mainIndex = sheet.children.findIndex((child) => child && child.id === "main");
  sheet.children.splice(mainIndex + 1, 0, column);
  writeJson(data);
  log(`layout: added hidden sp-task column to ${file}`);
  process.exit(0);
}

fail(`unknown command: ${command}`);
