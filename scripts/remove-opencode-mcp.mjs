#!/usr/bin/env node
// Remove one MCP server entry from an opencode config (JSONC: comments and
// trailing commas are allowed and preserved).
//
// Usage: node remove-opencode-mcp.mjs <opencode.jsonc> [server-name]
// SP_WORKFLOW_BACKUP_DIR: if set, the original file is copied there before writing.

import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";

const file = process.argv[2];
const name = process.argv[3] || "super-productivity";
const backupDir = process.env.SP_WORKFLOW_BACKUP_DIR || "";

if (!file) {
  console.error("usage: remove-opencode-mcp.mjs <opencode.jsonc> [server-name]");
  process.exit(1);
}

const text = readFileSync(file, "utf8");
let i = 0;

const fail = (message) => {
  console.error(`remove-opencode-mcp: ${message}`);
  process.exit(1);
};

const skipTrivia = () => {
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) fail("unterminated block comment");
      i = end + 2;
      continue;
    }
    break;
  }
};

const parseString = () => {
  const start = i;
  i++;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === '"') {
      i++;
      const raw = text.slice(start, i);
      let value;
      try {
        value = JSON.parse(raw);
      } catch {
        value = raw.slice(1, -1);
      }
      return { start, end: i, value };
    }
    i++;
  }
  fail("unterminated string");
};

const parseValue = () => {
  skipTrivia();
  const start = i;
  const c = text[i];
  if (c === "{") return parseObject();
  if (c === "[") return parseArray();
  if (c === '"') {
    const s = parseString();
    return { type: "string", start: s.start, end: s.end, value: s.value };
  }
  while (i < text.length && !/[\s,\]}/]/.test(text[i])) i++;
  if (i === start) fail(`unexpected character ${JSON.stringify(c)} at ${i}`);
  return { type: "literal", start, end: i };
};

const parseObject = () => {
  const start = i;
  i++;
  const props = [];
  for (;;) {
    skipTrivia();
    if (text[i] === "}") {
      i++;
      return { type: "object", start, end: i, props };
    }
    if (text[i] !== '"') fail(`expected key at ${i}`);
    const key = parseString();
    skipTrivia();
    if (text[i] !== ":") fail(`expected ':' at ${i}`);
    i++;
    const value = parseValue();
    props.push({ key: key.value, keyStart: key.start, value });
    skipTrivia();
    if (text[i] === ",") {
      i++;
      continue;
    }
    if (text[i] === "}") {
      i++;
      return { type: "object", start, end: i, props };
    }
    fail(`expected ',' or '}' at ${i}`);
  }
};

const parseArray = () => {
  const start = i;
  i++;
  const items = [];
  for (;;) {
    skipTrivia();
    if (text[i] === "]") {
      i++;
      return { type: "array", start, end: i, items };
    }
    items.push(parseValue());
    skipTrivia();
    if (text[i] === ",") {
      i++;
      continue;
    }
    if (text[i] === "]") {
      i++;
      return { type: "array", start, end: i, items };
    }
    fail(`expected ',' or ']' at ${i}`);
  }
};

const root = parseValue();
const prop = (node, key) => {
  if (!node || node.type !== "object") return null;
  const found = node.props.find((p) => p.key === key);
  return found ? found.value : null;
};

const servers = prop(prop(root, "mcp"), "servers");
if (!servers || servers.type !== "object") {
  console.log(`opencode: no mcp.servers in ${file}; nothing to remove`);
  process.exit(0);
}
const index = servers.props.findIndex((p) => p.key === name);
if (index < 0) {
  console.log(`opencode: MCP server ${name} not configured in ${file}; nothing to remove`);
  process.exit(0);
}

const target = servers.props[index];
let from;
let to;
if (index < servers.props.length - 1) {
  from = target.keyStart;
  to = servers.props[index + 1].keyStart;
} else if (index > 0) {
  const prev = servers.props[index - 1];
  from = prev.value.end;
  to = target.value.end;
} else {
  from = target.keyStart;
  to = target.value.end;
}

const next = text.slice(0, from) + text.slice(to);

if (backupDir) {
  mkdirSync(backupDir, { recursive: true });
  copyFileSync(file, join(backupDir, `opencode-${basename(file)}`));
}
const tmp = `${file}.${process.pid}.tmp`;
writeFileSync(tmp, next);
renameSync(tmp, file);
console.log(`opencode: removed MCP server ${name} from ${file}`);
