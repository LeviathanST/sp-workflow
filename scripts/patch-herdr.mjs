#!/usr/bin/env node
// Patch (or unpatch) herdr config idempotently: bind alt-s to the ot-task
// panel, add the hidden ot-task column to a layout, or remove them again.
// Also migrates the old sp-task panel ids left by sp-workflow.
//
// Usage:
//   node patch-herdr.mjs keys            <keys.json>
//   node patch-herdr.mjs layout          <layout.json>
//   node patch-herdr.mjs keys-remove     <keys.json>
//   node patch-herdr.mjs layout-remove   <layout.json>
//
// Exit codes: 0 changed or already in the wanted state, 3 skipped (manual
// step needed), 1 error.
// TODO_WORKFLOW_BACKUP_DIR: if set, the original file is copied there before writing.

import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";

const [command, file] = process.argv.slice(2);
const backupDir = process.env.TODO_WORKFLOW_BACKUP_DIR || "";

const ID = "ot-task";
const LEGACY_ID = "sp-task";
const TOGGLE = `layout.toggle:${ID}`;
const LEGACY_TOGGLE = `layout.toggle:${LEGACY_ID}`;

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

const isTaskColumn = (node, ids = [ID, LEGACY_ID]) =>
  Boolean(node) && typeof node === "object" &&
  (ids.includes(node.id) || (node.content && ids.includes(node.content.mod)));

const hasTaskColumn = (node) => {
  if (!node || typeof node !== "object") return false;
  if (isTaskColumn(node, [ID])) return true;
  if (Array.isArray(node.children)) return node.children.some(hasTaskColumn);
  return false;
};

const filterTaskColumns = (node, ids) => {
  let removed = false;
  if (!node || typeof node !== "object") return removed;
  if (Array.isArray(node.children)) {
    const kept = [];
    for (const child of node.children) {
      if (isTaskColumn(child, ids)) {
        removed = true;
        continue;
      }
      if (filterTaskColumns(child, ids)) removed = true;
      kept.push(child);
    }
    node.children = kept;
  }
  return removed;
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
  let changed = false;
  const legacyKeys = Object.keys(data.global).filter((key) => data.global[key] === LEGACY_TOGGLE);
  const currentKeys = Object.keys(data.global).filter((key) => data.global[key] === TOGGLE);
  if (legacyKeys.length) {
    if (!currentKeys.length) {
      data.global[legacyKeys[0]] = TOGGLE;
      currentKeys.push(legacyKeys[0]);
      log(`keys: migrated ${legacyKeys[0]} -> ${TOGGLE} in ${file}`);
    }
    for (const key of legacyKeys.slice(currentKeys.length ? (currentKeys[0] === legacyKeys[0] ? 1 : 0) : 0)) {
      delete data.global[key];
    }
    changed = true;
  }
  if (currentKeys.length) {
    if (changed) writeJson(data);
    else log(`keys: ot-task toggle already bound in ${file}`);
    process.exit(0);
  }
  if (data.global["alt-s"] !== undefined) {
    skip(
      `keys: alt-s is already used by ${JSON.stringify(data.global["alt-s"])} in ${file}; bind layout.toggle:ot-task manually in herdr`,
    );
  }
  data.global["alt-s"] = TOGGLE;
  writeJson(data);
  log(`keys: added alt-s -> ${TOGGLE} in ${file}`);
  process.exit(0);
}

if (command === "keys-remove") {
  const data = readJson();
  if (!data || typeof data !== "object" || !data.global || typeof data.global !== "object") {
    fail(`No "global" keymap in ${file}`);
  }
  const keys = Object.keys(data.global).filter(
    (key) => data.global[key] === TOGGLE || data.global[key] === LEGACY_TOGGLE,
  );
  if (!keys.length) {
    log(`keys: no layout.toggle:ot-task binding in ${file}`);
    process.exit(0);
  }
  for (const key of keys) delete data.global[key];
  writeJson(data);
  log(`keys: removed ${keys.join(", ")} (layout.toggle:ot-task) from ${file}`);
  process.exit(0);
}

if (command === "layout-remove") {
  const data = readJson();
  if (!filterTaskColumns(data, [ID, LEGACY_ID])) {
    log(`layout: no ot-task column in ${file}`);
    process.exit(0);
  }
  writeJson(data);
  log(`layout: removed ot-task column from ${file}`);
  process.exit(0);
}

if (command === "layout") {
  const data = readJson();
  let changed = filterTaskColumns(data, [LEGACY_ID]);
  if (changed) log(`layout: removed legacy sp-task column from ${file}`);
  if (hasTaskColumn(data)) {
    if (changed) writeJson(data);
    else log(`layout: ot-task column already present in ${file}`);
    process.exit(0);
  }
  const sheet = findSheet(data);
  if (!sheet) {
    if (changed) writeJson(data);
    skip(
      `layout: no sheet/main node in ${file}; add herdr/patches/ot-task-column.json beside "main" manually`,
    );
  }
  const column = {
    id: ID,
    type: "column",
    children: [
      {
        id: "ot-task-body",
        type: "block",
        content: { mod: ID },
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
  log(`layout: added hidden ot-task column to ${file}`);
  process.exit(0);
}

fail(`unknown command: ${command}`);
