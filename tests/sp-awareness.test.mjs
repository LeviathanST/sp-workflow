import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "sp-workflow-awareness-"));
const configHome = path.join(home, "config");
const dataDir = path.join(home, "data");
fs.mkdirSync(path.join(configHome, "superProductivity"), { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(configHome, "superProductivity", "local-rest-api-token"), "test-token\n");

process.env.XDG_CONFIG_HOME = configHome;
process.env.SP_MCP_DATA_DIR = dataDir;

const bindingsFile = path.join(dataDir, "session-tasks.json");
const cacheFile = path.join(dataDir, "sp-awareness-cache.json");

const tasks = {
  T1: {
    id: "T1",
    title: "Redesign UI/UX Ganbarou có prototype React",
    isDone: false,
    projectId: "P1",
    subTaskIds: ["S1", "S2"],
  },
  S1: { id: "S1", title: "Prototype Lô 01", isDone: true, parentId: "T1" },
  S2: { id: "S2", title: "Bảng đối chiếu", isDone: false, parentId: "T1" },
  T2: { id: "T2", title: "Task cache cũ", isDone: false, projectId: "P1", subTaskIds: [] },
  T3: { id: "T3", title: "Task xong rồi", isDone: true, projectId: "P1", subTaskIds: [] },
};

let networkDown = false;
const response = (body) => ({ ok: body.ok === true, async json() { return body; } });
globalThis.fetch = async (input) => {
  if (networkDown) throw new Error("ECONNREFUSED");
  const url = String(input);
  if (url.endsWith("/projects")) return response({ ok: true, data: [{ id: "P1", title: "Ganbarou" }] });
  const match = url.match(/\/tasks\/([^/]+)$/);
  if (match) {
    const task = tasks[decodeURIComponent(match[1])];
    return task ? response({ ok: true, data: { task } }) : response({ ok: false });
  }
  return response({ ok: false });
};

const plugin = (await import(pathToFileURL(path.join(root, "opencode/plugins/sp-awareness.ts")).href)).default;

const hooks = {};
const entries = new Map();
const childSessions = new Set(["ses_child"]);
const ctx = {
  session: {
    hook(name, callback) {
      hooks[name] = callback;
      return Promise.resolve({ dispose() {} });
    },
    get: async ({ sessionID }) => ({
      id: sessionID,
      ...(childSessions.has(sessionID) ? { parentID: "ses_a" } : {}),
    }),
    instructions: {
      entry: {
        put: async ({ sessionID, key, value }) => {
          entries.set(`${sessionID}:${key}`, value);
        },
      },
    },
  },
};

plugin.setup(ctx);
await new Promise((resolve) => setTimeout(resolve, 10));

after(() => fs.rmSync(home, { recursive: true, force: true }));

let sessions = {};

const writeBindings = () => fs.writeFileSync(bindingsFile, JSON.stringify({ sessions }));

const prompt = async (sessionID) => {
  await hooks.prompt({ sessionID });
  return entries.get(`${sessionID}:sp`);
};

const guard = async (sessionID) => {
  const event = { sessionID, system: [] };
  await hooks.context(event);
  return event.system.map((part) => part.text).join("\n");
};

test("prompt hook sets the tracked task block", async () => {
  sessions = { ses_a: { taskId: "T1", at: new Date().toISOString() } };
  writeBindings();
  const block = await prompt("ses_a");
  assert.match(block, /Redesign UI\/UX Ganbarou có prototype React/);
  assert.match(block, /project "Ganbarou"/);
  assert.match(block, /- \[x\] Prototype Lô 01/);
  assert.match(block, /- \[ \] Bảng đối chiếu/);
  assert.match(block, /Đồng hồ phiên: chưa chạy\./);
  assert.match(block, /start_task\(T1\)/);
  assert.match(block, /DỪNG trước khi sửa file/);
  assert.match(block, /rpm-tasks/);
  assert.match(block, /stop_task/);
  assert.doesNotMatch(block, /task ngắn/);
});

test("context hook appends SP-GUARD for a bound task", async () => {
  sessions = { ses_a: { taskId: "T1", at: new Date().toISOString() } };
  writeBindings();
  const text = await guard("ses_a");
  assert.match(text, /SP-GUARD: task "Redesign UI\/UX Ganbarou có prototype React"/);
  assert.match(text, /đồng hồ phiên: chưa chạy/);
  assert.match(text, /start_task\(T1\)/);
  assert.match(text, /DỪNG/);
  assert.match(text, /rpm-tasks/);
});

test("clock on uses leafId for the tracked action", async () => {
  sessions = {
    ses_a: { taskId: "T1", startedAt: new Date().toISOString(), leafId: "S2", at: new Date().toISOString() },
  };
  writeBindings();
  const text = await guard("ses_a");
  assert.match(text, /đồng hồ phiên: đang chạy/);
  const block = await prompt("ses_a");
  assert.match(block, /đang chạy cho action "Bảng đối chiếu"/);
});

test("unbound session gets a task proposal prompt and guard", async () => {
  sessions = {};
  writeBindings();
  const block = await prompt("ses_empty");
  assert.match(block, /chưa gắn task nào/);
  assert.match(block, /skill/);
  assert.match(block, /rpm-tasks/);
  assert.match(block, /start_task\(id\)/);
  assert.doesNotMatch(block, /task ngắn/);
  const text = await guard("ses_empty");
  assert.match(text, /SP-GUARD: phiên chưa gắn task nào/);
  assert.match(text, /rpm-tasks/);
  assert.doesNotMatch(text, /task ngắn/);
});

test("child session gets one line and no guard", async () => {
  sessions = {};
  writeBindings();
  const block = await prompt("ses_child");
  assert.match(block, /phiên con \(subagent\)/);
  assert.equal(await guard("ses_child"), "");
});

test("done task asks for a new task instead of tracking", async () => {
  sessions = { ses_done: { taskId: "T3", at: new Date().toISOString() } };
  writeBindings();
  const block = await prompt("ses_done");
  assert.match(block, /đã xong/);
  assert.match(block, /rpm-tasks/);
  assert.match(block, /Không tự tạo task\./);
  const text = await guard("ses_done");
  assert.match(text, /đã xong/);
  assert.match(text, /rpm-tasks/);
  assert.match(text, /không tự tạo/);
});

test("unreachable SP falls back to the last cached task", async () => {
  networkDown = true;
  sessions = { ses_stale: { taskId: "T2", at: new Date().toISOString() } };
  writeBindings();
  fs.writeFileSync(
    cacheFile,
    JSON.stringify({
      sessions: {
        ses_stale: {
          id: "T2",
          title: "Task cache cũ",
          isDone: false,
          projectId: "P1",
          projectTitle: "Ganbarou",
          subs: [{ id: "S1", title: "Sub cũ", isDone: false }],
          fetchedAt: Date.now() - 3_600_000,
        },
      },
    }),
  );
  const block = await prompt("ses_stale");
  assert.match(block, /Task cache cũ/);
  assert.match(block, /lần đọc cuối/);
  assert.match(block, /start_task\(T2\)/);
  const text = await guard("ses_stale");
  assert.match(text, /SP-GUARD/);
  assert.match(text, /Task cache cũ/);
  assert.match(text, /trạng thái cache/);
  networkDown = false;
});

test("unreachable SP without cache reports it and keeps the task id", async () => {
  networkDown = true;
  sessions = { ses_unreach: { taskId: "T9", at: new Date().toISOString() } };
  writeBindings();
  const block = await prompt("ses_unreach");
  assert.match(block, /chưa đọc được Super Productivity/);
  assert.match(block, /T9/);
  const text = await guard("ses_unreach");
  assert.match(text, /SP-GUARD/);
  assert.match(text, /T9/);
  networkDown = false;
});
