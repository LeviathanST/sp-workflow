#!/usr/bin/env node
// Point an opencode config at the todo-workflow repo instead of copying
// skills, plugin and command files into ~/.config/opencode.
//
// Usage:
//   node patch-opencode-config.mjs apply  <opencode.jsonc> <repo-dir>
//   node patch-opencode-config.mjs remove <opencode.jsonc> <repo-dir>
//
// apply adds or refreshes:
//   skills         += <repo-dir>/opencode/skills
//   plugins        += <repo-dir>/opencode/plugins/ot-awareness
//   commands.idea   = { description, template: "{file:<repo-dir>/opencode/commands/idea.md}" }
//
// remove drops exactly those entries; commands.idea only when its template
// points at <repo-dir>. JSONC comments and trailing commas are preserved.
// Exit codes: 0 changed or already in the wanted state, 1 error.
// TODO_WORKFLOW_BACKUP_DIR: if set, the original file is copied there before writing.

import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";

const [command, file, repoDir] = process.argv.slice(2);
const backupDir = process.env.TODO_WORKFLOW_BACKUP_DIR || "";

const fail = (message) => {
  console.error(`patch-opencode-config: ${message}`);
  process.exit(1);
};

if (!command || !file || !repoDir || (command !== "apply" && command !== "remove")) {
  fail("usage: patch-opencode-config.mjs apply|remove <opencode.jsonc> <repo-dir>");
}

const SKILLS_DIR = join(repoDir, "opencode", "skills");
const PLUGIN_DIR = join(repoDir, "opencode", "plugins", "ot-awareness");
const IDEA_COMMAND = {
  description:
    "Draft a sudden idea as a polished note in the right OpenTodo project, write only after approval",
  template: `{file:${join(repoDir, "opencode", "commands", "idea.md")}}`,
};
const INDENT = "  ";

// --- JSONC spans -------------------------------------------------------------

function parse(text) {
  let i = 0;
  const failAt = (message) => fail(`cannot parse config: ${message} at offset ${i}`);

  const skipTrivia = () => {
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text.startsWith("//", i)) {
        while (i < text.length && text[i] !== "\n") i++;
        continue;
      }
      if (text.startsWith("/*", i)) {
        const end = text.indexOf("*/", i + 2);
        if (end < 0) failAt("unterminated block comment");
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
          failAt("bad string");
        }
        return { type: "string", start, end: i, value };
      }
      i++;
    }
    failAt("unterminated string");
  };

  const parseValue = () => {
    skipTrivia();
    const start = i;
    const c = text[i];
    if (c === "{") return parseObject();
    if (c === "[") return parseArray();
    if (c === '"') return parseString();
    while (i < text.length && !/[\s,\]}/]/.test(text[i])) i++;
    if (i === start) failAt(`unexpected character ${JSON.stringify(c)}`);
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
      if (text[i] !== '"') failAt("expected a key");
      const key = parseString();
      skipTrivia();
      if (text[i] !== ":") failAt("expected ':'");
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
      failAt("expected ',' or '}'");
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
      failAt("expected ',' or ']'");
    }
  };

  const root = parseValue();
  skipTrivia();
  if (i !== text.length) failAt("unexpected content after the root value");
  if (root.type !== "object") fail("config root must be an object");
  return root;
}

// --- edits -------------------------------------------------------------------

const propOf = (node, key) =>
  node && node.type === "object" ? node.props.find((p) => p.key === key) ?? null : null;

const indentOf = (text, pos) => {
  const lineStart = text.lastIndexOf("\n", pos) + 1;
  const lead = text.slice(lineStart, pos);
  return /^[ \t]*$/.test(lead) ? lead : INDENT;
};

const commaBetween = (text, from, to) => {
  let i = from;
  while (i < to) {
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    if (text.startsWith("//", i)) {
      const nl = text.indexOf("\n", i);
      if (nl < 0 || nl > to) return -1;
      i = nl + 1;
      continue;
    }
    if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      if (end < 0 || end > to) return -1;
      i = end + 2;
      continue;
    }
    return text[i] === "," ? i : -1;
  }
  return -1;
};

const pretty = (value, indent) =>
  JSON.stringify(value, null, 2)
    .split("\n")
    .map((line, index) => (index === 0 ? line : indent + line))
    .join("\n");

const insertProp = (text, obj, key, valueText, indent, closeIndent) => {
  const close = obj.end - 1;
  const body = `${JSON.stringify(key)}: ${valueText}`;
  if (obj.props.length === 0) {
    return `${text.slice(0, obj.start + 1)}\n${indent}${body}\n${closeIndent}${text.slice(close)}`;
  }
  const last = obj.props[obj.props.length - 1];
  const comma = commaBetween(text, last.value.end, close);
  const insertion = `\n${indent}${body}\n${closeIndent}`;
  if (comma >= 0) {
    return `${text.slice(0, close)}${insertion}${text.slice(close)}`;
  }
  return `${text.slice(0, last.value.end)},${text.slice(last.value.end, close)}${insertion}${text.slice(close)}`;
};

const applyRemovals = (text, spans) => {
  let out = text;
  for (const { from, to } of [...spans].sort((a, b) => b.from - a.from)) {
    out = out.slice(0, from) + out.slice(to);
  }
  return out;
};

const removeProp = (text, obj, prop) => {
  const index = obj.props.indexOf(prop);
  const spans = [{ from: prop.keyStart, to: prop.value.end }];
  const afterTo = index + 1 < obj.props.length ? obj.props[index + 1].keyStart : obj.end - 1;
  const commaAfter = commaBetween(text, prop.value.end, afterTo);
  if (commaAfter >= 0) {
    spans.push({ from: commaAfter, to: commaAfter + 1 });
  } else if (index > 0) {
    const commaBefore = commaBetween(text, obj.props[index - 1].value.end, prop.keyStart);
    if (commaBefore >= 0) spans.push({ from: commaBefore, to: commaBefore + 1 });
  }
  return applyRemovals(text, spans);
};

const addArrayEntry = (text, arr, value) => {
  if (arr.items.some((item) => item.type === "string" && item.value === value)) return text;
  const valueText = JSON.stringify(value);
  if (arr.items.length === 0) {
    return `${text.slice(0, arr.start + 1)}${valueText}${text.slice(arr.start + 1)}`;
  }
  const last = arr.items[arr.items.length - 1];
  const comma = commaBetween(text, last.end, arr.end - 1);
  if (comma >= 0) return `${text.slice(0, comma + 1)} ${valueText},${text.slice(comma + 1)}`;
  return text.slice(0, last.end) + `, ${valueText}` + text.slice(last.end);
};

const removeArrayEntry = (text, arr, value) => {
  const index = arr.items.findIndex((item) => item.type === "string" && item.value === value);
  if (index < 0) return text;
  const item = arr.items[index];
  if (arr.items.length === 1) return text.slice(0, item.start) + text.slice(item.end);
  if (index < arr.items.length - 1) {
    return text.slice(0, item.start) + text.slice(arr.items[index + 1].start);
  }
  return text.slice(0, arr.items[index - 1].end) + text.slice(item.end);
};

const listNodeOf = (text, key) => {
  const root = parse(text);
  const prop = propOf(root, key);
  if (!prop) return { root, prop: null, list: null };
  if (prop.value.type === "array") return { root, prop, list: prop.value };
  if (prop.value.type === "object" && key === "skills") {
    const paths = propOf(prop.value, "paths");
    if (paths && paths.value.type === "array") return { root, prop, list: paths.value };
  }
  fail(`"${key}" in ${file} is neither an array nor a readable list; fix it by hand`);
};

const rootIndentOf = (text, root) =>
  root.props.length ? indentOf(text, root.props[0].keyStart) : INDENT;

const applyList = (text, key, value) => {
  const { root, prop, list } = listNodeOf(text, key);
  if (list) return addArrayEntry(text, list, value);
  const indent = rootIndentOf(text, root);
  const valueText = `[\n${indent}${INDENT}${JSON.stringify(value)}\n${indent}]`;
  return insertProp(text, root, key, valueText, indent, "");
};

const removeList = (text, key, value) => {
  const { root, prop, list } = listNodeOf(text, key);
  if (!list) return text;
  if (!list.items.some((item) => item.type === "string" && item.value === value)) return text;
  if (list.items.length === 1 && prop.value === list) return removeProp(text, root, prop);
  return removeArrayEntry(text, list, value);
};

const ideaTemplateOf = (node) => {
  if (node.type !== "object") return null;
  const template = propOf(node, "template");
  return template?.value.type === "string" ? template.value.value : null;
};

const ownedIdea = (node) => ideaTemplateOf(node) === IDEA_COMMAND.template;

const sameIdea = (node) => {
  const description = propOf(node, "description");
  return (
    ownedIdea(node) &&
    description?.value.type === "string" &&
    description.value.value === IDEA_COMMAND.description
  );
};

const applyIdea = (text) => {
  const root = parse(text);
  const commandsProp = propOf(root, "commands");
  const rootIndent = rootIndentOf(text, root);
  if (!commandsProp) {
    const ideaKeyIndent = rootIndent + INDENT;
    const ideaText = pretty(IDEA_COMMAND, ideaKeyIndent);
    const commandsText = `{\n${ideaKeyIndent}"idea": ${ideaText}\n${rootIndent}}`;
    return insertProp(text, root, "commands", commandsText, rootIndent, "");
  }
  if (commandsProp.value.type !== "object") fail(`"commands" in ${file} is not an object`);
  const commands = commandsProp.value;
  const commandsIndent = indentOf(text, commandsProp.keyStart);
  const ideaKeyIndent = commandsIndent + INDENT;
  const idea = propOf(commands, "idea");
  const ideaText = pretty(IDEA_COMMAND, ideaKeyIndent);
  if (!idea) {
    return insertProp(text, commands, "idea", ideaText, ideaKeyIndent, commandsIndent);
  }
  if (sameIdea(idea.value)) return text;
  return text.slice(0, idea.value.start) + ideaText + text.slice(idea.value.end);
};

const removeIdea = (text) => {
  const root = parse(text);
  const commandsProp = propOf(root, "commands");
  const commands = commandsProp?.value;
  const idea = propOf(commands, "idea");
  if (!idea || !ownedIdea(idea.value)) return text;
  if (commands.props.length === 1) return removeProp(text, root, commandsProp);
  return removeProp(text, commands, idea);
};

// --- run ---------------------------------------------------------------------

const original = readFileSync(file, "utf8");
let next = original;
if (command === "apply") {
  next = applyList(next, "skills", SKILLS_DIR);
  next = applyList(next, "plugins", PLUGIN_DIR);
  next = applyIdea(next);
} else {
  next = removeList(next, "skills", SKILLS_DIR);
  next = removeList(next, "plugins", PLUGIN_DIR);
  next = removeList(next, "plugins", join(repoDir, "opencode", "plugins", "sp-awareness"));
  next = removeIdea(next);
  // Deleting a property from a hand-formatted object can leave a line with
  // only indentation; drop those so the file does not grow blank lines.
  for (;;) {
    const tidy = next.replace(/\n[ \t]+\n/g, "\n");
    if (tidy === next) break;
    next = tidy;
  }
}

if (next === original) {
  console.log(`opencode: ${file} already ${command === "apply" ? "points at" : "free of"} ${repoDir}`);
  process.exit(0);
}
parse(next);
if (backupDir) {
  mkdirSync(backupDir, { recursive: true });
  copyFileSync(file, join(backupDir, `opencode-config-${basename(file)}`));
}
const tmp = `${file}.${process.pid}.tmp`;
writeFileSync(tmp, next);
renameSync(tmp, file);
console.log(`opencode: ${command === "apply" ? "updated" : "cleaned"} ${file} for ${repoDir}`);
