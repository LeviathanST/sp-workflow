import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Agent awareness cho Super Productivity.
 *
 * Mỗi phiên opencode nhận hai lớp:
 * - Instructions entry `sp` (đặt lại mỗi prompt): task đang gắn, project,
 *   Actions dạng checkbox và trạng thái đồng hồ phiên; phiên chưa gắn task
 *   thì nhận lời đề xuất tạo task.
 * - `SP-GUARD` đẩy vào system mỗi request model qua hook `context` (chạy cả
 *   sau tool continuation): buộc agent so việc đang làm với task, dừng đề
 *   xuất khi lệch, gọi start_task khi đồng hồ phiên chưa chạy.
 *
 * Binding đọc từ session-tasks.json; task đọc từ Local REST của app. Task
 * đọc được gần nhất được cache để SP tắt vẫn còn context mà tham chiếu.
 * Session con (subagent) chỉ nhận một dòng không hỏi gì về SP.
 */

const DATA_DIR =
  process.env.SP_MCP_DATA_DIR || join(homedir(), ".local", "share", "super-productivity-mcp");
const BINDINGS = join(DATA_DIR, "session-tasks.json");
const CACHE_FILE = join(DATA_DIR, "sp-awareness-cache.json");
const TOKEN_FILE = join(
  process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
  "superProductivity",
  "local-rest-api-token",
);
const API = "http://127.0.0.1:3876";
const KEY = "sp";
const TASK_TTL = 5_000;
const STALE_TTL = 20_000;
const PROJECT_TTL = 60_000;
const HTTP_TIMEOUT = 1_500;

type Bound = { taskId?: string; startedAt?: string; leafId?: string };

type SubTask = { id: string; title: string; isDone: boolean };

type TaskInfo = {
  id: string;
  title: string;
  isDone: boolean;
  projectId?: string;
  projectTitle?: string | null;
  subs: SubTask[];
  fetchedAt: number;
};

type TaskState = { task: TaskInfo | null; stale: boolean };

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, value: unknown): void {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    // Cache là best-effort; không được làm hỏng luồng prompt.
  }
}

function boundEntry(sessionID: string): Bound | null {
  try {
    const all = readJson<Record<string, unknown>>(BINDINGS, {});
    const sessions = (all?.sessions ?? {}) as Record<string, Bound>;
    const entry = sessions?.[sessionID];
    return entry && typeof entry.taskId === "string" && entry.taskId ? entry : null;
  } catch {
    return null;
  }
}

function token(): string | null {
  try {
    const value = readFileSync(TOKEN_FILE, "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}

async function restGet<T>(path: string): Promise<T | null> {
  const t = token();
  if (!t) return null;
  try {
    const res = await fetch(`${API}${path}`, {
      headers: { Authorization: `Bearer ${t}` },
      signal: AbortSignal.timeout(HTTP_TIMEOUT),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as any;
    return body?.ok ? (body.data as T) : null;
  } catch {
    return null;
  }
}

async function getTask(id: string): Promise<Record<string, any> | null> {
  const data = await restGet<Record<string, any>>(`/tasks/${encodeURIComponent(id)}`);
  if (!data) return null;
  const task = (data as any).task ?? data;
  return task && typeof task === "object" ? task : null;
}

let projectCache: { at: number; byId: Map<string, string> } = { at: 0, byId: new Map() };

async function projectTitle(projectId?: string): Promise<string | null> {
  if (!projectId) return null;
  const now = Date.now();
  if (now - projectCache.at >= PROJECT_TTL) {
    const data = await restGet<any>("/projects");
    const list = Array.isArray(data) ? data : Array.isArray(data?.projects) ? data.projects : null;
    if (list) {
      const byId = new Map<string, string>();
      for (const p of list) {
        if (p && typeof p.id === "string" && typeof p.title === "string") byId.set(p.id, p.title);
      }
      projectCache = { at: now, byId };
    } else {
      projectCache = { at: now, byId: projectCache.byId };
    }
  }
  return projectCache.byId.get(projectId) ?? null;
}

async function readTask(id: string): Promise<TaskInfo | null> {
  const task = await getTask(id);
  if (!task) return null;

  const subIds: string[] = Array.isArray(task.subTaskIds) ? task.subTaskIds : [];
  const subTasks = await Promise.all(
    subIds.map(async (subId): Promise<SubTask | null> => {
      const sub = await getTask(String(subId));
      if (!sub) return null;
      return {
        id: String(sub.id ?? subId),
        title: String(sub.title ?? ""),
        isDone: !!sub.isDone,
      };
    }),
  );

  const projectId = typeof task.projectId === "string" ? task.projectId : undefined;
  return {
    id,
    title: String(task.title ?? ""),
    isDone: !!task.isDone,
    projectId,
    projectTitle: await projectTitle(projectId),
    subs: subTasks.filter((sub): sub is SubTask => !!sub),
    fetchedAt: Date.now(),
  };
}

type CacheFile = { sessions?: Record<string, TaskInfo> };

function cacheGet(sessionID: string, taskId: string): TaskInfo | null {
  const all = readJson<CacheFile>(CACHE_FILE, {});
  const hit = all.sessions?.[sessionID];
  return hit && hit.id === taskId ? hit : null;
}

function cachePut(sessionID: string, task: TaskInfo): void {
  const all = readJson<CacheFile>(CACHE_FILE, {});
  const sessions = { ...(all.sessions ?? {}) };
  const prev = sessions[sessionID];
  if (prev && prev.id === task.id && task.fetchedAt - prev.fetchedAt < 30_000) return;
  sessions[sessionID] = task;
  const ids = Object.keys(sessions);
  if (ids.length > 50) {
    ids.sort((a, b) => (sessions[a]?.fetchedAt ?? 0) - (sessions[b]?.fetchedAt ?? 0));
    for (const old of ids.slice(0, ids.length - 50)) delete sessions[old];
  }
  writeJson(CACHE_FILE, { sessions });
}

const mem = new Map<string, { at: number; state: TaskState }>();

async function taskState(sessionID: string, taskId: string): Promise<TaskState> {
  const key = `${sessionID}:${taskId}`;
  const now = Date.now();
  const hit = mem.get(key);
  const ttl = hit && hit.state.task && !hit.state.stale ? TASK_TTL : STALE_TTL;
  if (hit && now - hit.at < ttl) return hit.state;

  const fresh = await readTask(taskId);
  let state: TaskState;
  if (fresh) {
    cachePut(sessionID, fresh);
    state = { task: fresh, stale: false };
  } else {
    const cached = cacheGet(sessionID, taskId);
    state = cached ? { task: cached, stale: true } : { task: null, stale: false };
  }
  if (mem.size > 200) mem.clear();
  mem.set(key, { at: now, state });
  return state;
}

function hm(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function stamp(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "không rõ";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function staleLine(fetchedAt: number): string {
  return `SP không đọc được Super Productivity lúc này; trạng thái trên là lần đọc cuối lúc ${stamp(fetchedAt)}.`;
}

function clockLine(task: TaskInfo, entry: Bound): string {
  if (!entry.startedAt) return "Đồng hồ phiên: chưa chạy.";
  const leaf = task.subs.find((sub) => sub.id === entry.leafId);
  const at = hm(entry.startedAt);
  return `Đồng hồ phiên: đang chạy cho action "${leaf?.title ?? task.title}"${at ? ` từ ${at}` : ""}.`;
}

function rules(id: string): string {
  return [
    "Luật theo dõi (bắt buộc):",
    `- Trong phạm vi title + Actions: làm tiếp. Nếu đồng hồ phiên chưa chạy, gọi start_task(${id}) trước khi sửa file hoặc chạy việc.`,
    "- Lệch hướng hoặc thêm deliverable ngoài Actions (setup Storybook, đổi scope...): DỪNG trước khi sửa file. Nói ngắn task đang lệch gì. Tạo task mới hoặc thêm subtask thì gọi tool `skill` với id `rpm-tasks` để dựng draft đúng template RPM rồi trình draft và chờ người dùng duyệt; không tạo task một dòng. Chỉ sửa title hoặc notes của task hiện tại mới được đề xuất ngắn rồi chờ duyệt. Duyệt rồi mới ghi SP bằng MCP (update_task / create_task); tạo task mới hoặc đổi việc sang task khác thì gọi start_task(id mới) để gắn phiên.",
    "- Người dùng bảo nghỉ hoặc xong việc: gọi stop_task.",
  ].join("\n");
}

function taskBlock(task: TaskInfo, entry: Bound, stale: boolean): string {
  const project = task.projectTitle ? ` trong project "${task.projectTitle}"` : "";
  if (task.isDone) {
    return [
      `SP: task "${task.title}" (id ${task.id})${project} đã xong.`,
      "Nếu lượt này có việc mới: gọi tool `skill` với id `rpm-tasks` để dựng draft RPM block trong project phù hợp, trình draft và chờ người dùng duyệt; duyệt rồi mới tạo task và gọi start_task(id). Không tự tạo task.",
      stale ? staleLine(task.fetchedAt) : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  const lines = [`SP: phiên này đang theo dõi task "${task.title}" (id ${task.id})${project}.`];
  if (task.subs.length) {
    lines.push("Actions:");
    for (const sub of task.subs) {
      lines.push(`- [${sub.isDone ? "x" : " "}] ${sub.title}`);
    }
  }
  lines.push(clockLine(task, entry));
  lines.push(rules(task.id));
  if (stale) lines.push(staleLine(task.fetchedAt));
  return lines.join("\n");
}

function guardFor(task: TaskInfo, entry: Bound, stale: boolean): string {
  if (task.isDone) {
    return `SP-GUARD: task "${task.title}" (id ${task.id}) đã xong. Việc mới thì qua skill \`rpm-tasks\` (gọi tool \`skill\`, dựng draft, chờ duyệt) rồi mới tạo và gọi start_task; không tự tạo.`;
  }
  const project = task.projectTitle ? `, project ${task.projectTitle}` : "";
  const clock = entry.startedAt ? "đang chạy" : "chưa chạy";
  return [
    `SP-GUARD: task "${task.title}" (id ${task.id})${project}; đồng hồ phiên: ${clock}.`,
    `Trước khi sửa file ở lượt này: nếu yêu cầu lệch title/Actions hoặc thêm deliverable mới thì DỪNG, nêu lệch ngắn; task hoặc subtask mới phải qua skill \`rpm-tasks\` (gọi tool \`skill\` với id \`rpm-tasks\`), trình draft và chờ người dùng duyệt rồi mới ghi SP và mới sửa file. Nếu trong phạm vi và đồng hồ chưa chạy thì gọi start_task(${task.id}) trước.`,
    stale ? "(SP không đọc được lúc này; task là trạng thái cache gần nhất.)" : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const EMPTY = [
  "SP: phiên này chưa gắn task nào trong Super Productivity.",
  "Nếu tin nhắn này giao một việc thực thi cụ thể (không phải hỏi đáp hay tìm hiểu ngắn): TRƯỚC KHI làm, gọi tool `skill` với id `rpm-tasks` để hỏi cho đủ và dựng draft RPM block trong project phù hợp; trình draft và chỉ ghi sau khi người dùng duyệt, không tạo task một dòng. Tạo xong gọi start_task(id). Không tự tạo task hay start_task.",
  "Người dùng từ chối hoặc chủ đề họ đã cấm hỏi thì thôi; chỉ đề xuất lại khi có việc mới hoặc task vừa xong.",
].join("\n");

const EMPTY_GUARD =
  "SP-GUARD: phiên chưa gắn task nào. Nếu lượt này giao việc thực thi cụ thể (không phải hỏi đáp), trước khi làm hãy gọi tool `skill` với id `rpm-tasks`, dựng draft RPM block trong project phù hợp, trình draft và chờ người dùng duyệt; không tạo task một dòng hay tự tạo. Người dùng đã từ chối chủ đề này thì thôi.";

const CHILD =
  "SP: phiên con (subagent). Đừng hỏi hay đề xuất gì về Super Productivity, đừng gọi start_task, stop_task hay update_task. Chỉ làm phần việc cha giao và trả kết quả.";

function unreachableBlock(taskId: string): string {
  return `SP: phiên này gắn task id ${taskId} nhưng chưa đọc được Super Productivity và chưa có trạng thái cache. Khi cần ghi SP, kiểm tra app bằng MCP get_task; không tự tạo task.`;
}

function unreachableGuard(taskId: string): string {
  return `SP-GUARD: gắn task id ${taskId} nhưng chưa đọc được task. Lệch hướng thì dừng và đề xuất, không tự sửa SP; kiểm tra app bằng get_task khi cần ghi.`;
}

async function reminderText(sessionID: string, entry: Bound | null): Promise<string> {
  if (!entry) return EMPTY;
  const state = await taskState(sessionID, entry.taskId as string);
  return state.task ? taskBlock(state.task, entry, state.stale) : unreachableBlock(entry.taskId as string);
}

async function guardText(sessionID: string, entry: Bound | null): Promise<string> {
  if (!entry) return EMPTY_GUARD;
  const state = await taskState(sessionID, entry.taskId as string);
  return state.task ? guardFor(state.task, entry, state.stale) : unreachableGuard(entry.taskId as string);
}

const childCache = new Map<string, boolean>();

async function isChildSession(ctx: any, sessionID: string): Promise<boolean> {
  const hit = childCache.get(sessionID);
  if (hit !== undefined) return hit;
  let child = false;
  try {
    const info = await ctx.session.get({ sessionID });
    const session = (info as any)?.session ?? info;
    child = !!(session?.parentID || session?.parentId || session?.parent_id);
  } catch {
    // Không chắc thì coi như phiên chính.
  }
  if (childCache.size > 500) childCache.clear();
  childCache.set(sessionID, child);
  return child;
}

export default {
  id: "sp.reminder",
  server: async () => ({}),
  setup(ctx: any) {
    try {
      if (typeof ctx.session?.hook === "function") {
        Promise.resolve(
          ctx.session.hook("context", async (event: any) => {
            try {
              const sessionID = typeof event?.sessionID === "string" ? event.sessionID : "";
              if (!sessionID || !Array.isArray(event?.system)) return;
              if (await isChildSession(ctx, sessionID)) return;
              const text = await guardText(sessionID, boundEntry(sessionID));
              event.system.push({ type: "text", text });
            } catch {
              // Không chặn request model.
            }
          }),
        ).catch((error: any) => {
          console.error("[sp-awareness] context hook unavailable:", error?.message ?? error);
        });
      }
    } catch (error: any) {
      console.error("[sp-awareness] context hook unavailable:", error?.message ?? error);
    }

    ctx.session.hook("prompt", async (event: any) => {
      const sessionID = typeof event?.sessionID === "string" ? event.sessionID : "";
      if (!sessionID) return;
      try {
        let value: string;
        if (await isChildSession(ctx, sessionID)) {
          value = CHILD;
        } else {
          value = await reminderText(sessionID, boundEntry(sessionID));
        }
        await ctx.session.instructions.entry.put({ sessionID, key: KEY, value });
      } catch {
        // Không chặn lượt gửi nếu SP hoặc file binding lỗi.
      }
    });
  },
};
