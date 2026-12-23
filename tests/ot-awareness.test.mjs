import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "todo-workflow-awareness-"));
const configHome = path.join(home, "config");
const dataDir = path.join(home, "data");
fs.mkdirSync(path.join(configHome, "opentodo"), { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(configHome, "opentodo", "opencode-token"), "test-token\n");

process.env.XDG_CONFIG_HOME = configHome;
process.env.TODO_WORKFLOW_DATA_DIR = dataDir;

const bindingsFile = path.join(dataDir, "session-tasks.json");
const cacheFile = path.join(dataDir, "ot-awareness-cache.json");

const tasks = {
  T1: {
    id: "T1",
    title: "Redesign UI/UX Ganbarou có prototype React",
    completed_at: null,
    project_id: "P1",
    parent_id: null,
    position: 1,
    deleted_at: null,
  },
  S1: {
    id: "S1",
    title: "Prototype Lô 01",
    completed_at: 1700000000000,
    project_id: "P1",
    parent_id: "T1",
    position: 2,
    deleted_at: null,
  },
  S2: {
    id: "S2",
    title: "Bảng đối chiếu",
    completed_at: null,
    project_id: "P1",
    parent_id: "T1",
    position: 3,
    deleted_at: null,
  },
  T2: {
    id: "T2",
    title: "Task cache cũ",
    completed_at: null,
    project_id: "P1",
    parent_id: null,
    position: 4,
    deleted_at: null,
  },
  T3: {
    id: "T3",
    title: "Task xong rồi",
    completed_at: 1700000000000,
    project_id: "P1",
    parent_id: null,
    position: 5,
    deleted_at: null,
  },
};

let networkDown = false;
const response = (status, body) => ({ ok: status >= 200 && status < 300, status, async json() { return body; } });
globalThis.fetch = async (input) => {
  if (networkDown) throw new Error("ECONNREFUSED");
  const url = new URL(String(input));
  if (url.pathname === "/api/v1/projects") {
    return response(200, { projects: [{ id: "P1", name: "Ganbarou" }] });
  }
  if (url.pathname === "/api/v1/tasks") {
    const projectId = url.searchParams.get("project_id");
    const list = Object.values(tasks).filter((task) => !projectId || task.project_id === projectId);
    return response(200, { tasks: list });
  }
  const match = url.pathname.match(/^\/api\/v1\/tasks\/([^/]+)$/);
  if (match) {
    const task = tasks[decodeURIComponent(match[1])];
    return task ? response(200, task) : response(404, { error: { code: "not_found" } });
  }
  return response(404, { error: { code: "not_found" } });
};

const plugin = (await import(pathToFileURL(path.join(root, "opencode/plugins/ot-awareness/index.ts")).href)).default;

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
  return entries.get(`${sessionID}:ot`);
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

test("context hook appends OT-GUARD for a bound task", async () => {
  sessions = { ses_a: { taskId: "T1", at: new Date().toISOString() } };
  writeBindings();
  const text = await guard("ses_a");
  assert.match(text, /OT-GUARD: task "Redesign UI\/UX Ganbarou có prototype React"/);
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
  assert.match(text, /OT-GUARD: phiên chưa gắn task nào/);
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

test("unreachable OpenTodo falls back to the last cached task", async () => {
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
  assert.match(text, /OT-GUARD/);
  assert.match(text, /Task cache cũ/);
  assert.match(text, /trạng thái cache/);
  networkDown = false;
});

test("unreachable OpenTodo without cache reports it and keeps the task id", async () => {
  networkDown = true;
  sessions = { ses_unreach: { taskId: "T9", at: new Date().toISOString() } };
  writeBindings();
  const block = await prompt("ses_unreach");
  assert.match(block, /chưa đọc được OpenTodo/);
  assert.match(block, /T9/);
  const text = await guard("ses_unreach");
  assert.match(text, /OT-GUARD/);
  assert.match(text, /T9/);
  networkDown = false;
});
