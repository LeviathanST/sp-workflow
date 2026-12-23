// Task hiện tại của phiên opencode đang focus, lấy từ OpenTodo.
//
// Proxy MCP (ot-mcp-proxy) ghi mapping sessionID -> taskId (và đồng hồ riêng
// của phiên: startedAt/leafId) khi agent gọi start_task. Mod này khớp terminal
// đang focus với phiên opencode, đọc mapping rồi gọi REST API của OpenTodo để
// lấy task, subtask và notes. Dòng đang track tô xanh: ưu tiên leafId của đồng
// hồ phiên, không có thì fallback timer account (/api/v1/time-entries/running).

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, checking, exec, focused, home, notify, panes, readTextFile, run, theme } from "herdr";

const CONFIG_FILE = ".config/todo-workflow/config.json";
const DATA_FILE = ".local/share/todo-workflow/session-tasks.json";
const DEFAULT_TOKEN_FILE = ".config/opentodo/opencode-token";
const DEFAULT_API = "http://127.0.0.1:8090";
const PANEL = "ot-task";

function normalizeTask(raw) {
  return {
    ...raw,
    isDone: Boolean(raw.completed_at),
    notes: raw.description ?? "",
    subTaskIds: [],
  };
}

function pathForRead(value) {
  const h = home();
  if (typeof value !== "string" || !value) return `${h}/${DEFAULT_TOKEN_FILE}`;
  if (value === "~") return h;
  if (value.startsWith("~/")) return `${h}/${value.slice(2)}`;
  if (value.startsWith("/")) return value;
  return `${h}/${value}`;
}

function normalizeApi(value) {
  let raw = typeof value === "string" && value.trim() ? value.trim() : DEFAULT_API;
  raw = raw.replace(/\/+$/, "");
  if (raw.endsWith("/mcp")) raw = raw.slice(0, -4);
  return raw;
}

async function readConfig() {
  try {
    const raw = await readTextFile(`${home()}/${CONFIG_FILE}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function directoryOf(s) {
  return s?.directory ?? s?.path ?? s?.location?.directory ?? null;
}

/* Phiên opencode khớp với terminal đang focus: đúng title và, nếu có, đúng
   thư mục làm việc. Title trống thì chỉ khớp thư mục khi duy nhất một phiên. */
function matchSessions(sessions, title, cwd) {
  const rows = Array.isArray(sessions) ? sessions : [];
  if (title) {
    const byTitle = rows.filter((s) => s.title === title);
    const narrowed = byTitle.filter((s) => {
      const d = directoryOf(s);
      return !d || !cwd || d === cwd;
    });
    return (narrowed.length ? narrowed : byTitle).map((s) => s.id);
  }
  if (cwd) {
    const byDir = rows.filter((s) => directoryOf(s) === cwd);
    return byDir.length === 1 ? byDir.map((s) => s.id) : [];
  }
  return [];
}

const sessionsStale = (fetchedAt, now, ttlMs = 10000) =>
  !fetchedAt || now - fetchedAt >= ttlMs;

export default class SpTask extends View {
  init(_props, cx) {
    this.task = null;
    this.subtasks = [];
    this.error = null;
    this.boundTaskId = null;
    this.currentTaskId = null;
    this.busySubtask = null;
    this.notesOpen = true;
    this.subtasksOpen = true;
    this.focusedTerminal = null;
    this.focusedSessions = [];
    this.sessionsCache = [];
    this.sessionsFetchedAt = 0;

    if (checking()) return;

    cx.spawn((cx) => this.reload(cx));
    cx.timer.every(2000, (cx) => cx.spawn((cx) => this.reload(cx)));

    cx.timer.every(1000, (cx) => {
      const f = focused();
      const terminal = f?.agent ?? f?.terminal ?? null;
      if (terminal === this.focusedTerminal) return;
      this.focusedTerminal = terminal;
      this.focusedSessions = [];
      if (!terminal) return;
      cx.spawn(async (cx) => {
        await this.loadFocusedSessions();
        await this.reload(cx);
      });
    });
  }

  async loadFocusedSessions() {
    const terminal = this.focusedTerminal;
    if (!terminal) {
      this.focusedSessions = [];
      return;
    }
    try {
      const f = focused();
      const ag = agents().find((a) => a.address === terminal);
      const paneInfo = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
      const title = String(ag?.title ?? "").replace(/^OC \| /, "");
      const cwd = paneInfo?.cwd ?? f?.cwd ?? null;

      let matched = matchSessions(this.sessionsCache, title, cwd);
      if (!matched.length || sessionsStale(this.sessionsFetchedAt, Date.now())) {
        const res = await exec("opencode", ["api", "get", "/api/session"]);
        if (res.code === 0) {
          const payload = JSON.parse(res.stdout);
          this.sessionsCache = Array.isArray(payload)
            ? payload
            : payload.sessions ?? payload.data ?? [];
          this.sessionsFetchedAt = Date.now();
          matched = matchSessions(this.sessionsCache, title, cwd);
        }
      }
      this.focusedSessions = matched;
    } catch {
      this.focusedSessions = [];
    }
  }

  async readBindings() {
    try {
      const cfg = await readConfig();
      const dir = pathForRead(cfg.dataDir || ".local/share/todo-workflow").replace(/\/+$/, "");
      const raw = await readTextFile(`${dir}/session-tasks.json`);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed.sessions === "object" && parsed.sessions
        ? parsed.sessions
        : {};
    } catch {
      return {};
    }
  }

  async settings() {
    const cfg = await readConfig();
    const tokenRaw = await readTextFile(pathForRead(cfg.tokenFile || DEFAULT_TOKEN_FILE));
    const token = String(tokenRaw ?? "").trim();
    if (!token) throw new Error("chưa có token OpenTodo (Settings -> Integrations -> API tokens)");
    return { api: normalizeApi(cfg.url), token };
  }

  async apiRequest(method, pathname, body) {
    const { api, token } = await this.settings();
    const args = ["-sS", "-m", "5", "-X", method, "-H", `Authorization: Bearer ${token}`];
    if (body !== undefined) {
      args.push("-H", "Content-Type: application/json", "-d", JSON.stringify(body));
    }
    args.push(`${api}${pathname}`);
    const res = await exec("curl", args);
    if (res.code !== 0) throw new Error(res.stderr.trim() || `curl trả ${res.code}`);
    if (!String(res.stdout ?? "").trim()) return null;
    let parsed;
    try {
      parsed = JSON.parse(res.stdout);
    } catch {
      throw new Error("OpenTodo trả dữ liệu không phải JSON");
    }
    if (parsed && parsed.error) {
      throw new Error(String(parsed.error.message ?? parsed.error.code ?? "OpenTodo trả lỗi"));
    }
    return parsed;
  }

  async fetchTask(taskId) {
    const raw = await this.apiRequest("GET", `/api/v1/tasks/${encodeURIComponent(taskId)}`);
    if (!raw?.id) throw new Error("không đọc được task");
    return normalizeTask(raw);
  }

  async fetchSubtasks(task) {
    const projectId = task?.project_id;
    const pathname = projectId
      ? `/api/v1/tasks?project_id=${encodeURIComponent(projectId)}`
      : "/api/v1/tasks";
    const body = await this.apiRequest("GET", pathname);
    const list = Array.isArray(body?.tasks) ? body.tasks : [];
    return list
      .filter((item) => item && item.parent_id === task.id && !item.deleted_at)
      .sort((a, b) => (a.position ?? a.created_at ?? 0) - (b.position ?? b.created_at ?? 0))
      .map(normalizeTask);
  }

  async fetchCurrentTaskId() {
    try {
      const body = await this.apiRequest("GET", "/api/v1/time-entries/running");
      const entry = body?.entry ?? null;
      if (!entry) return null;
      const id = entry.taskId ?? entry.task_id ?? entry.task?.id ?? null;
      return typeof id === "string" && id ? id : null;
    } catch {
      return null;
    }
  }

  async toggleSubtask(sub, cx) {
    if (this.busySubtask) return;
    this.busySubtask = sub.id;
    cx.notify();
    try {
      await this.apiRequest("PATCH", `/api/v1/tasks/${encodeURIComponent(sub.id)}`, {
        completed_at: sub.isDone ? null : Date.now(),
      });
    } catch (e) {
      notify({
        title: "Không cập nhật được subtask",
        body: String(e?.message ?? e),
        level: "error",
        timeout: 6000,
      });
    }
    this.busySubtask = null;
    await this.reload(cx);
  }

  async reload(cx) {
    await this.loadFocusedSessions();
    const sessions = await this.readBindings();
    const bound = this.focusedSessions.map((id) => sessions[id]).find(Boolean);
    const taskId = bound?.taskId ?? null;
    if (this.boundTaskId !== taskId) {
      this.notesOpen = true;
      this.subtasksOpen = true;
    }

    if (!taskId) {
      this.boundTaskId = null;
      this.currentTaskId = null;
      this.task = null;
      this.subtasks = [];
      this.error = null;
      cx.notify();
      return;
    }

    try {
      const task = await this.fetchTask(taskId);
      this.task = task;
      this.subtasks = await this.fetchSubtasks(task);
      // Đồng hồ riêng của phiên (startedAt/leafId do proxy ghi) thắng timer toàn cục.
      const sessionActiveId = bound?.startedAt && bound.leafId ? bound.leafId : null;
      this.currentTaskId = sessionActiveId ?? (await this.fetchCurrentTaskId());
      this.error = null;
      this.boundTaskId = taskId;
    } catch (e) {
      this.task = null;
      this.subtasks = [];
      this.currentTaskId = null;
      this.boundTaskId = taskId;
      this.error = String(e?.message ?? e);
    }
    cx.notify();
  }

  checkbox(done, active, t) {
    const blue = t.ansi4 ?? t.accent ?? "#7aa2f7";
    return h_flex()
      .size(15)
      .flex_none()
      .rounded(4)
      .border_1()
      .border_color(active ? blue : t.border ?? t.input)
      .when(done, (el) => el.bg(t.raised))
      .items_center()
      .justify_center()
      .text_size(10)
      .text_color(active ? blue : t.muted)
      .child(done ? "✓" : "");
  }

  subtaskRow(sub, t, cx) {
    const busy = this.busySubtask === sub.id;
    const active = this.currentTaskId === sub.id;
    const blue = t.ansi4 ?? t.accent ?? "#7aa2f7";
    const row = h_flex()
      .id(`ot-sub-${sub.id}`)
      .gap(6)
      .items_start()
      .px(4)
      .py(3)
      .rounded(6)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover ?? t.raised))
      .when(busy, (el) => el.opacity(0.5))
      .on_click((_, c) => this.toggleSubtask(sub, c))
      .child(this.checkbox(sub.isDone, active, t))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(
            div()
              .text_size(12.5)
              .text_color(active ? blue : sub.isDone ? t.dim : t.foreground)
              .when(active, (el) => el.font_semibold())
              .when(sub.isDone, (el) => el.line_through())
              .child(String(sub.title ?? ""))
          )
          .when(Boolean(sub.notes && sub.notes.trim()), (el) =>
            el.child(div().text_size(11).text_color(t.dim).child(String(sub.notes).trim()))
          )
      );
    return row;
  }

  richLine(text, t) {
    const parts = String(text).split("**");
    if (parts.length === 1) {
      return div().text_size(12.25).text_color(t.muted).child(text);
    }
    const row = h_flex().flex_wrap().items_start().gap(0);
    let bold = false;
    for (const part of parts) {
      if (part !== "") {
        row.child(
          div()
            .text_size(12.25)
            .text_color(bold ? t.foreground : t.muted)
            .when(bold, (el) => el.font_semibold())
            .child(part)
        );
      }
      bold = !bold;
    }
    return row;
  }

  bulletLine(content, t) {
    return h_flex()
      .items_start()
      .gap(6)
      .child(div().w(8).flex_none().text_size(12.25).text_color(t.dim).child("•"))
      .child(div().flex_1().min_w(0).child(this.richLine(content, t)));
  }

  notesView(t, cx) {
    const text = String(this.task?.notes ?? "").trim();
    if (!text) return null;
    const head = h_flex()
      .id("ot-notes-toggle")
      .gap(6)
      .items_center()
      .cursor_pointer()
      .hover((s) => s.opacity(0.85))
      .on_click((_, c) => {
        this.notesOpen = !this.notesOpen;
        c.notify();
      })
      .child(div().text_size(11.5).text_color(t.dim).child(this.notesOpen ? "[-]" : "[+]"))
      .child(div().text_size(11.5).text_color(t.dim).child("Notes"));
    if (!this.notesOpen) return head;

    const view = v_flex().gap(3);
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trimEnd();
      if (!line.trim()) {
        view.child(div().h(6));
        continue;
      }
      const heading = line.trim().match(/^\*\*(.+?)\*\*:?$/);
      if (heading) {
        view.child(
          div().text_size(11.5).font_semibold().text_color(t.foreground).child(heading[1])
        );
        continue;
      }
      const bullet = line.trim().match(/^[-*]\s+(.*)$/);
      if (bullet) {
        view.child(this.bulletLine(bullet[1], t));
        continue;
      }
      view.child(this.richLine(line.trim(), t));
    }
    return v_flex().gap(4).child(head).child(view);
  }

  render(cx) {
    const t = theme();

    const close = h_flex()
      .id("ot-task-close")
      .size(22)
      .items_center()
      .justify_center()
      .rounded(6)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover ?? t.raised).text_color(t.foreground))
      .cursor_pointer()
      .on_click(() => run("layout.hide", { id: PANEL }))
      .child("×");

    const body = v_flex().gap(8);
    if (this.error) {
      body.child(div().text_size(12.5).text_color(t.muted).child(`Không đọc được task: ${this.error}`));
    } else if (!this.focusedTerminal) {
      body.child(div().text_size(12.5).text_color(t.dim).child("Chưa focus terminal nào"));
    } else if (!this.focusedSessions.length) {
      body.child(div().text_size(12.5).text_color(t.dim).child("Không khớp được phiên opencode của terminal này"));
    } else if (!this.boundTaskId) {
      body.child(div().text_size(12.5).text_color(t.dim).child("Phiên này chưa start task nào"));
    } else if (this.task) {
      const taskActive = this.currentTaskId === this.task.id;
      const blue = t.ansi4 ?? t.accent ?? "#7aa2f7";
      body.child(div().text_size(11.5).text_color(t.dim).child("Task của phiên đang focus"));
      body.child(div().text_size(15).font_semibold().text_color(taskActive ? blue : t.foreground).child(String(this.task.title ?? "(không có tiêu đề)")));
      if (this.task.isDone) {
        body.child(div().text_size(11.5).text_color(t.dim).child("đã xong"));
      }

      const notes = this.notesView(t, cx);
      if (notes) body.child(notes);

      if (this.subtasks.length) {
        const head = h_flex()
          .id("ot-subtasks-toggle")
          .gap(6)
          .items_center()
          .cursor_pointer()
          .hover((s) => s.opacity(0.85))
          .on_click((_, c) => {
            this.subtasksOpen = !this.subtasksOpen;
            c.notify();
          })
          .child(div().text_size(11.5).text_color(t.dim).child(this.subtasksOpen ? "[-]" : "[+]"))
          .child(div().text_size(11.5).text_color(t.dim).child("Subtasks"));
        const block = v_flex().gap(4).child(head);
        if (this.subtasksOpen) {
          const list = v_flex().gap(1);
          for (const sub of this.subtasks) list.child(this.subtaskRow(sub, t, cx));
          block.child(list);
        }
        body.child(block);
      }
    } else {
      body.child(div().text_size(12.5).text_color(t.dim).child("đang đọc task..."));
    }

    return v_flex()
      .id(PANEL)
      .size_full()
      .min_h(0)
      .p(14)
      .gap(8)
      .bg(t.surface ?? t.background)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .child(div().flex_1().text_size(14).font_semibold().child("OpenTodo"))
          .child(close)
      )
      .child(div().flex_1().min_h(0).overflow_y_scrollbar().child(body));
  }
}
