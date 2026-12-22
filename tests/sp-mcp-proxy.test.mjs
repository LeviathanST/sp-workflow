import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sp-workflow-proxy-"));
const dataDir = path.join(tmp, "data");
fs.mkdirSync(dataDir, { recursive: true });
const bindingsFile = path.join(dataDir, "session-tasks.json");
fs.writeFileSync(bindingsFile, JSON.stringify({ sessions: {} }));

const tasks = {
  P: { id: "P", title: "Parent task", isDone: false, projectId: "proj", subTaskIds: ["S1", "S2", "S3"] },
  S1: { id: "S1", title: "Sub done", isDone: true, parentId: "P" },
  S2: { id: "S2", title: "Sub open", isDone: false, parentId: "P" },
  S3: { id: "S3", title: "Sub new", isDone: false, parentId: "P" },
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
    const taskMatch = url.pathname.match(/^\/tasks\/([^/]+)$/);
    const timeMatch = url.pathname.match(/^\/tasks\/([^/]+)\/time$/);
    if (req.method === "GET" && taskMatch) {
      const task = tasks[decodeURIComponent(taskMatch[1])];
      return task
        ? send(200, { ok: true, data: { task } })
        : send(404, { ok: false, error: { code: "TASK_NOT_FOUND", message: "Task not found" } });
    }
    if (req.method === "GET" && url.pathname === "/status") {
      return send(200, { ok: true, data: { todayStr: "2026-12-22" } });
    }
    if (req.method === "POST" && timeMatch) {
      timePosts.push({ id: decodeURIComponent(timeMatch[1]), body: JSON.parse(raw || "{}") });
      return send(200, { ok: true, data: {} });
    }
    send(404, { ok: false, error: { code: "NOT_FOUND", message: "Not found" } });
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

process.env.SP_LOCAL_REST_URL = `http://127.0.0.1:${server.address().port}`;
process.env.SP_LOCAL_REST_TOKEN = "test-token";
process.env.SP_MCP_DATA_DIR = dataDir;

const require = createRequire(import.meta.url);
const proxy = require(path.join(root, "bin/sp-mcp-proxy"));

after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const reset = () => {
  fs.writeFileSync(bindingsFile, JSON.stringify({ sessions: {} }));
  timePosts.length = 0;
};

const msg = (sessionID, args) => ({
  params: {
    name: "super-productivity_start_task",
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

test("start_task from a subtask binds the top-level task and keeps the subtask as leaf", async () => {
  reset();
  const result = await proxy.handleStart(msg("ses_sub", { taskId: "S3" }));
  assert.equal(result.trackedTaskId, "S3");
  const current = binding("ses_sub");
  assert.equal(current.taskId, "P");
  assert.equal(current.leafId, "S3");
  assert.ok(current.startedAt);
});

test("complete_task of a tracked subtask keeps the parent binding and logs time on the subtask", async () => {
  reset();
  await proxy.handleStart(msg("ses_sub", { taskId: "S3" }));
  ageClock("ses_sub");
  await proxy.prepareFlush("complete_task", msg("ses_sub", { taskId: "S3" }));
  const current = binding("ses_sub");
  assert.equal(current.taskId, "P");
  assert.equal(current.startedAt, undefined);
  assert.equal(current.leafId, undefined);
  assert.equal(timePosts.length, 1);
  assert.equal(timePosts[0].id, "S3");
  assert.equal(timePosts[0].body.date, "2026-12-22");
  assert.ok(timePosts[0].body.duration >= 4000);
});

test("start_task from a parent picks the first unfinished subtask", async () => {
  reset();
  await proxy.handleStart(msg("ses_parent", { taskId: "P" }));
  const current = binding("ses_parent");
  assert.equal(current.taskId, "P");
  assert.equal(current.leafId, "S2");
});

test("complete_task of the bound parent drops the binding", async () => {
  reset();
  await proxy.handleStart(msg("ses_parent", { taskId: "P" }));
  ageClock("ses_parent");
  await proxy.prepareFlush("complete_task", msg("ses_parent", { taskId: "P" }));
  assert.equal(binding("ses_parent"), undefined);
  assert.equal(timePosts.length, 1);
  assert.equal(timePosts[0].id, "S2");
});

test("stop_task stops the clock and keeps the binding", async () => {
  reset();
  await proxy.handleStart(msg("ses_stop", { taskId: "P" }));
  const stopped = await proxy.handleStop(msg("ses_stop", {}));
  assert.equal(stopped.stopped, true);
  const current = binding("ses_stop");
  assert.equal(current.taskId, "P");
  assert.equal(current.startedAt, undefined);
  assert.equal(current.leafId, undefined);
});

test("start_task refuses a done subtask", async () => {
  reset();
  await assert.rejects(
    () => proxy.handleStart(msg("ses_done", { taskId: "S1" })),
    (error) => error.code === "TASK_DONE",
  );
  assert.equal(binding("ses_done"), undefined);
});

test("start_task without a session id returns INVALID_INPUT", async () => {
  reset();
  await assert.rejects(
    () => proxy.handleStart(msg("", { taskId: "P" })),
    (error) => error.code === "INVALID_INPUT",
  );
});
