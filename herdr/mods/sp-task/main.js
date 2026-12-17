// Task hiện tại của phiên opencode đang focus, lấy từ Super Productivity.
//
// Plugin opencode (proxy quanh sp-mcp) ghi mapping sessionID -> taskId (và đồng
// hồ riêng của phiên: startedAt/leafId) khi agent gọi start_task. Mod này khớp
// terminal đang focus với phiên opencode, đọc mapping rồi gọi Local REST của SP
// để lấy task, subtask và notes. Dòng đang track tô xanh: ưu tiên leafId của
// đồng hồ phiên, không có thì fallback currentTaskId toàn cục của SP.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, checking, exec, focused, home, notify, panes, readTextFile, run, theme } from "herdr";

const DATA_FILE = ".local/share/super-productivity-mcp/session-tasks.json";
const TOKEN_FILE = ".config/superProductivity/local-rest-api-token";
const API = "http://127.0.0.1:3876";
const PANEL = "sp-task";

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
      const raw = await readTextFile(`${home()}/${DATA_FILE}`);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed.sessions === "object" && parsed.sessions
        ? parsed.sessions
        : {};
    } catch {
      return {};
    }
  }

  async readToken() {
    const tokenRaw = await readTextFile(`${home()}/${TOKEN_FILE}`);
    const token = String(tokenRaw ?? "").trim();
    if (!token) throw new Error("chưa bật Local REST API trong SP");
    return token;
  }

  async fetchTask(taskId) {
    const token = await this.readToken();
    const res = await exec("curl", [
      "-sS",
      "-m",
      "3",
      "-H",
      `Authorization: Bearer ${token}`,
      `${API}/tasks/${encodeURIComponent(taskId)}`,
    ]);
    if (res.code !== 0) throw new Error(res.stderr.trim() || `curl trả ${res.code}`);
    const body = JSON.parse(res.stdout);
    if (!body?.ok) throw new Error(String(body?.error?.message ?? body?.error?.code ?? "không đọc được task"));
    return body?.data?.task ?? body?.data ?? null;
  }

  async fetchSubtasks(task) {
    const ids = Array.isArray(task?.subTaskIds) ? task.subTaskIds : [];
    if (!ids.length) return [];
    const results = await Promise.all(
      ids.map(async (id) => {
        try {
          return await this.fetchTask(id);
        } catch {
          return null;
        }
      })
    );
    return results.filter(Boolean);
  }

  async fetchCurrentTaskId() {
    try {
      const token = await this.readToken();
      const res = await exec("curl", [
        "-sS",
        "-m",
        "3",
        "-H",
        `Authorization: Bearer ${token}`,
        `${API}/status`,
      ]);
      if (res.code !== 0) return null;
      const body = JSON.parse(res.stdout);
      if (!body?.ok) return null;
      const data = body.data ?? {};
      const id = data.currentTaskId ?? data.currentTask?.id ?? null;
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
      const token = await this.readToken();
      const res = await exec("curl", [
        "-sS",
        "-m",
        "5",
        "-X",
        "PATCH",
        "-H",
        `Authorization: Bearer ${token}`,
        "-H",
        "Content-Type: application/json",
        "-d",
        JSON.stringify({ isDone: !sub.isDone }),
        `${API}/tasks/${encodeURIComponent(sub.id)}`,
      ]);
      if (res.code !== 0) throw new Error(res.stderr.trim() || `curl trả ${res.code}`);
      const body = JSON.parse(res.stdout);
      if (!body?.ok) throw new Error(String(body?.error?.message ?? body?.error?.code ?? "không cập nhật được subtask"));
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
      .id(`sp-sub-${sub.id}`)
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
      .id("sp-notes-toggle")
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
      .id("sp-task-close")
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
          .id("sp-subtasks-toggle")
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
          .child(div().flex_1().text_size(14).font_semibold().child("Super Productivity"))
          .child(close)
      )
      .child(div().flex_1().min_h(0).overflow_y_scrollbar().child(body));
  }
}
