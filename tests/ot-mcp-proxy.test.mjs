import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "todo-workflow-proxy-"));
const dataDir = path.join(tmp, "data");
fs.mkdirSync(dataDir, { recursive: true });
const bindingsFile = path.join(dataDir, "session-tasks.json");
fs.writeFileSync(bindingsFile, JSON.stringify({ sessions: {} }));

const tasks = {
  P: { id: "P", title: "Parent task", project_id: "proj", parent_id: null, completed_at: null, deleted_at: null, position: 1 },
  S1: { id: "S1", title: "Sub done", project_id: "proj", parent_id: "P", completed_at: 1700000000000, deleted_at: null, position: 2 },
  S2: { id: "S2", title: "Sub open", project_id: "proj", parent_id: "P", completed_at: null, deleted_at: null, position: 3 },
  S3: { id: "S3", title: "Sub new", project_id: "proj", parent_id: "P", completed_at: null, deleted_at: null, position: 4 },
};
const timePosts = [];

const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => {
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url, "http://127.0.0.1");
    const taskMatch = url.pathname.match(/^\/api\/v1\/tasks\/([^/]+)$/);
    if (req.method === "GET" && taskMatch) {
      const task = tasks[decodeURIComponent(taskMatch[1])];
      return task
        ? send(200, task)
        : send(404, { error: { code: "not_found", message: "task not found" } });
    }
    if (req.method === "GET" && url.pathname === "/api/v1/tasks") {
      const projectId = url.searchParams.get("project_id");
      const list = Object.values(tasks).filter((task) => !projectId || task.project_id === projectId);
      return send(200, { tasks: list });
    }
    if (req.method === "POST" && url.pathname === "/api/v1/time-entries") {
      const body = JSON.parse(raw || "{}");
      timePosts.push(body);
      return send(201, { id: "entry-1", ...body });
    }
    send(404, { error: { code: "not_found", message: "not found" } });
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

process.env.TODO_WORKFLOW_URL = `http://127.0.0.1:${server.address().port}`;
process.env.TODO_WORKFLOW_TOKEN = "test-token";
process.env.TODO_WORKFLOW_DATA_DIR = dataDir;

const require = createRequire(import.meta.url);
const proxy = require(path.join(root, "bin/ot-mcp-proxy"));

after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const reset = () => {
  fs.writeFileSync(bindingsFile, JSON.stringify({ sessions: {} }));
  timePosts.length = 0;
  tasks.P.completed_at = null;
  tasks.S2.completed_at = null;
  tasks.S3.completed_at = null;
};

const msg = (sessionID, args) => ({
  params: {
    name: "opentodo_start_task",
    arguments: args,
    _meta: sessionID ? { "ai.opencode/sessionID": sessionID } : {},
  },
});

const binding = (sessionID) => proxy.readBindings().sessions[sessionID];

const ageClock = (sessionID, ms = 5000) => {
  const data = proxy.readBindings();
  data.sessions[sessionID].startedAt = new Date(Date.now() - ms).toISOString();
  fs.writeFileSync(bindingsFile, JSON.stringify(data));
};

test("start_task from a subtask binds the parent task and keeps the subtask as leaf", async () => {
  reset();
  const result = await proxy.handleStart(msg("ses_sub", { taskId: "S3" }));
  assert.equal(result.trackedTaskId, "S3");
  const current = binding("ses_sub");
  assert.equal(current.taskId, "P");
  assert.equal(current.leafId, "S3");
  assert.ok(current.startedAt);
});

test("complete_tasks of a tracked subtask keeps the parent binding and logs time on the subtask", async () => {
  reset();
  await proxy.handleStart(msg("ses_sub", { taskId: "S3" }));
  ageClock("ses_sub");
  await proxy.prepareFlush("complete_tasks", msg("ses_sub", { ids: ["S3"] }));
  const current = binding("ses_sub");
  assert.equal(current.taskId, "P");
  assert.equal(current.startedAt, undefined);
  assert.equal(current.leafId, undefined);
  assert.equal(timePosts.length, 1);
  assert.equal(timePosts[0].taskId, "S3");
  assert.ok(Date.parse(timePosts[0].startedAt) < Date.parse(timePosts[0].endedAt));
  assert.ok(Date.parse(timePosts[0].endedAt) - Date.parse(timePosts[0].startedAt) >= 4000);
});

test("start_task from a parent picks the first unfinished subtask", async () => {
  reset();
  await proxy.handleStart(msg("ses_parent", { taskId: "P" }));
  const current = binding("ses_parent");
  assert.equal(current.taskId, "P");
  assert.equal(current.leafId, "S2");
});

test("complete_tasks of the bound parent drops the binding", async () => {
  reset();
  await proxy.handleStart(msg("ses_parent", { taskId: "P" }));
  ageClock("ses_parent");
  await proxy.prepareFlush("complete_tasks", msg("ses_parent", { ids: ["P"] }));
  assert.equal(binding("ses_parent"), undefined);
  assert.equal(timePosts.length, 1);
  assert.equal(timePosts[0].taskId, "S2");
});

test("stop_task stops the clock and keeps the binding", async () => {
  reset();
  await proxy.handleStart(msg("ses_stop", { taskId: "P" }));
  ageClock("ses_stop");
  const stopped = await proxy.handleStop(msg("ses_stop", {}));
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.taskId, "S2");
  assert.ok(stopped.loggedMs >= 4000);
  const current = binding("ses_stop");
  assert.equal(current.taskId, "P");
  assert.equal(current.startedAt, undefined);
  assert.equal(current.leafId, undefined);
});

test("start_task refuses a done task and a parent whose subtasks are all done", async () => {
  reset();
  tasks.S2.completed_at = 1700000000000;
  tasks.S3.completed_at = 1700000000000;
  await assert.rejects(
    () => proxy.handleStart(msg("ses_done", { taskId: "P" })),
    (error) => error.code === "TASK_DONE",
  );
  await assert.rejects(
    () => proxy.handleStart(msg("ses_done_sub", { taskId: "S2" })),
    (error) => error.code === "TASK_DONE",
  );
  assert.equal(binding("ses_done"), undefined);
  assert.equal(binding("ses_done_sub"), undefined);
});

test("start_task without a session id returns INVALID_INPUT", async () => {
  reset();
  await assert.rejects(
    () => proxy.handleStart(msg("", { taskId: "P" })),
    (error) => error.code === "INVALID_INPUT",
  );
});
