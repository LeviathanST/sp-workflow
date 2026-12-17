import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Agent awareness cho Super Productivity.
 *
 * Mỗi lượt gửi, chèn một dòng `SP:` vào context của phiên:
 * - Phiên chưa gắn task: nhắc agent hỏi một lần xem người dùng có muốn thêm
 *   RPM block vào Super Productivity để theo dõi không, dùng skill rpm-tasks.
 * - Phiên đã gắn task (proxy ghi khi agent gọi start_task): chèn title và các
 *   action hiện tại của task để agent có ngữ cảnh làm tiếp.
 *
 * Binding đọc từ session-tasks.json; task đọc từ Local REST của app.
 */

const BINDINGS = join(homedir(), ".local", "share", "super-productivity-mcp", "session-tasks.json");
const TOKEN_FILE = join(
  process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
  "superProductivity",
  "local-rest-api-token",
);
const API = "http://127.0.0.1:3876";
const KEY = "sp";
const TTL = 15_000;

type Bound = { taskId?: string; startedAt?: string; leafId?: string };

const EMPTY =
  "SP: phiên này chưa gắn task nào trong Super Productivity. Khi người dùng đang làm một việc cụ thể hoặc nói về kế hoạch, chủ động hỏi một lần xem có muốn thêm RPM block vào SP để theo dõi không; nếu đồng ý thì dùng skill rpm-tasks để hỏi cho đủ, đưa draft, chỉ ghi sau khi người dùng duyệt. Nếu người dùng muốn làm tiếp ngay, gọi start_task(blockId): proxy mở đồng hồ riêng cho phiên này, không cướp timer toàn cục của SP; khi ngừng làm việc gọi stop_task để ghi thời gian đã làm. Người dùng từ chối thì thôi với việc đó; chỉ hỏi lại khi có việc mới, block vừa xong, sang ngày mới, hoặc có một block cụ thể để đề xuất. Chủ đề người dùng đã cấm hỏi thì không hỏi nữa. Không tự tạo task hay start_task khi chưa được đồng ý.";

function boundEntry(sessionID: string): Bound | null {
  try {
    const all = JSON.parse(readFileSync(BINDINGS, "utf8")) as Record<string, unknown>;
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

async function getTask(id: string): Promise<Record<string, any> | null> {
  const t = token();
  if (!t) return null;
  try {
    const res = await fetch(`${API}/tasks/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${t}` },
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as any;
    if (!body?.ok) return null;
    return body?.data?.task ?? body?.data ?? null;
  } catch {
    return null;
  }
}

const cache = new Map<string, { at: number; value: string }>();

async function boundReminder(entry: Bound): Promise<string> {
  const taskId = String(entry.taskId ?? "");
  const task = await getTask(taskId);
  if (!task) {
    return `SP: phiên này đang gắn task id ${taskId} nhưng chưa đọc được Super Productivity. Kiểm tra app còn mở và Local REST API còn bật.`;
  }
  if (task.isDone) {
    return `SP: task "${task.title}" đã xong. Hỏi người dùng có muốn gắn một RPM block mới không; đừng tự tạo.`;
  }

  const lines = [`SP: phiên này đang theo dõi task "${task.title}" trong Super Productivity (id ${taskId}).`];
  const subIds = Array.isArray(task.subTaskIds) ? task.subTaskIds : [];
  const subs: Array<Record<string, any>> = [];
  for (const subId of subIds) {
    const sub = await getTask(String(subId));
    if (sub) subs.push(sub);
  }
  if (subs.length) {
    lines.push("Actions:");
    subs.forEach((sub) => {
      lines.push(`- [${sub.isDone ? "x" : " "}] ${sub.title}`);
    });
  }
  if (!entry.startedAt) {
    lines.push(`SP: đồng hồ phiên chưa chạy cho block này; khi bắt đầu làm việc, gọi start_task(${taskId}) để tính giờ.`);
  } else {
    const started = new Date(entry.startedAt);
    const hm = Number.isNaN(started.getTime())
      ? "không rõ giờ"
      : started.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false });
    const leaf = subs.find((sub) => sub.id === entry.leafId);
    const leafTitle = leaf?.title ?? task.title;
    lines.push(
      `SP: đồng hồ phiên đang chạy cho action "${leafTitle}" (từ ${hm}). Khi người dùng dừng hoặc nghỉ việc trên block này, gọi stop_task để ghi thời gian đã làm vào SP; đừng tự dừng khi còn đang làm.`,
    );
  }
  lines.push("Dùng ngữ cảnh này khi làm tiếp và cập nhật task trong SP khi trạng thái thật sự đổi.");
  return lines.join("\n");
}

async function reminder(sessionID: string, entry: Bound | null): Promise<string> {
  const cacheKey = `${sessionID}:${entry?.taskId ?? ""}:${entry?.startedAt ? "1" : "0"}:${entry?.leafId ?? ""}`;
  const now = Date.now();
  const hit = cache.get(cacheKey);
  if (hit && now - hit.at < TTL) return hit.value;

  let value: string;
  try {
    value = entry ? await boundReminder(entry) : EMPTY;
  } catch {
    value = entry
      ? `SP: phiên này đang gắn task id ${entry.taskId} nhưng chưa đọc được Super Productivity.`
      : EMPTY;
  }
  if (cache.size > 200) cache.clear();
  cache.set(cacheKey, { at: now, value });
  return value;
}

export default {
  id: "sp.reminder",
  server: async () => ({}),
  setup(ctx: any) {
    ctx.session.hook("prompt", async (event: any) => {
      const sessionID = typeof event?.sessionID === "string" ? event.sessionID : "";
      if (!sessionID) return;
      try {
        const value = await reminder(sessionID, boundEntry(sessionID));
        await ctx.session.instructions.entry.put({ sessionID, key: KEY, value });
      } catch {
        // Không chặn lượt gửi nếu SP hoặc file binding lỗi.
      }
    });
  },
};
