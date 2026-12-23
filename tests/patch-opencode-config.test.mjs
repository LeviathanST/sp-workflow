import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "scripts/patch-opencode-config.mjs");
const repo = "/tmp/todo-workflow-fixture";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "todo-workflow-oc-"));

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const skillsPath = path.join(repo, "opencode", "skills");
const pluginPath = path.join(repo, "opencode", "plugins", "ot-awareness");
const ideaTemplate = `{file:${path.join(repo, "opencode", "commands", "idea.md")}}`;

let count = 0;
const write = (text) => {
  const file = path.join(tmp, `opencode-${count++}.jsonc`);
  fs.writeFileSync(file, text);
  return file;
};

const run = (command, file, env = {}) =>
  execFileSync(process.execPath, [script, command, file, repo], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });

const parseJsonc = (text) => {
  let out = "";
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += text[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (c === '"') inString = false;
      i++;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      i++;
      continue;
    }
    if (text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (text.startsWith("/*", i)) {
      i = text.indexOf("*/", i + 2) + 2;
      continue;
    }
    out += c;
    i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
};

const base = `{
  // keep this comment
  "$schema": "https://opencode.ai/config.json",
  "default_agent": "partner",
  "plugins": ["-herdr-review.record"],
  "mcp": {
    "servers": {
      "demo": { "type": "local", "command": ["/bin/true"] },
    },
  },
  // trailing block
  /* block comment */
}
`;

test("apply adds skills, plugins and commands.idea and keeps comments", () => {
  const file = write(base);
  run("apply", file);
  const text = fs.readFileSync(file, "utf8");
  const parsed = parseJsonc(text);
  assert.match(text, /\/\/ keep this comment/);
  assert.match(text, /\/\/ trailing block/);
  assert.match(text, /\/\* block comment \*\//);
  assert.deepEqual(parsed.plugins, ["-herdr-review.record", pluginPath]);
  assert.deepEqual(parsed.skills, [skillsPath]);
  assert.equal(parsed.commands.idea.template, ideaTemplate);
  assert.match(parsed.commands.idea.description, /polished note/);
  assert.equal(parsed.default_agent, "partner");
  assert.equal(parsed.mcp.servers.demo.command[0], "/bin/true");
});

test("apply is idempotent", () => {
  const file = write(base);
  run("apply", file);
  const first = fs.readFileSync(file, "utf8");
  const output = run("apply", file);
  assert.match(output, /already points at/);
  assert.equal(fs.readFileSync(file, "utf8"), first);
});

test("apply appends to existing lists with trailing commas and nested skills.paths", () => {
  const file = write(`{
  "skills": ["/company/skills",],
  "plugins": ["pkg@1.0.0"],
  "commands": {
    "review": { "template": "Review $ARGUMENTS" }
  },
}
`);
  run("apply", file);
  const parsed = parseJsonc(fs.readFileSync(file, "utf8"));
  assert.deepEqual(parsed.skills, ["/company/skills", skillsPath]);
  assert.deepEqual(parsed.plugins, ["pkg@1.0.0", pluginPath]);
  assert.equal(parsed.commands.review.template, "Review $ARGUMENTS");
  assert.equal(parsed.commands.idea.template, ideaTemplate);
});

test("apply replaces a stale commands.idea without touching neighbours", () => {
  const file = write(`{
  "commands": {
    "idea": { "template": "old template", "description": "old" },
    "other": { "template": "keep me" }
  }
}
`);
  run("apply", file);
  const parsed = parseJsonc(fs.readFileSync(file, "utf8"));
  assert.equal(parsed.commands.idea.template, ideaTemplate);
  assert.equal(parsed.commands.other.template, "keep me");
});

test("remove drops only the entries apply owns", () => {
  const file = write(`{
  // keep this comment
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["-herdr-review.record", "${pluginPath}", "pkg@1.0.0"],
  "skills": ["/company/skills", "${skillsPath}"],
  "commands": {
    "idea": {
      "description": "ours",
      "template": "${ideaTemplate}"
    },
    "other": { "template": "keep me" }
  }
}
`);
  run("remove", file);
  const text = fs.readFileSync(file, "utf8");
  const parsed = parseJsonc(text);
  assert.match(text, /\/\/ keep this comment/);
  assert.deepEqual(parsed.plugins, ["-herdr-review.record", "pkg@1.0.0"]);
  assert.deepEqual(parsed.skills, ["/company/skills"]);
  assert.equal(parsed.commands.idea, undefined);
  assert.equal(parsed.commands.other.template, "keep me");
});

test("remove drops a user command named idea when its template is not ours", () => {
  const file = write(`{
  "skills": ["${skillsPath}"],
  "plugins": ["${pluginPath}"],
  "commands": { "idea": { "template": "user template" } }
}
`);
  run("remove", file);
  const parsed = parseJsonc(fs.readFileSync(file, "utf8"));
  assert.equal(parsed.skills, undefined);
  assert.equal(parsed.plugins, undefined);
  assert.equal(parsed.commands.idea.template, "user template");
});

test("apply writes a backup when TODO_WORKFLOW_BACKUP_DIR is set", () => {
  const file = write(base);
  const backup = path.join(tmp, "backup");
  run("apply", file, { TODO_WORKFLOW_BACKUP_DIR: backup });
  assert.equal(fs.readFileSync(path.join(backup, `opencode-config-${path.basename(file)}`), "utf8"), base);
});

test("an unreadable skills shape fails without touching the file", () => {
  const file = write(`{ "skills": "nope" }\n`);
  const result = spawnSync(process.execPath, [script, "apply", file, repo], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /neither an array/);
  assert.equal(fs.readFileSync(file, "utf8"), `{ "skills": "nope" }\n`);
});
