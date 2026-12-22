# sp-workflow

Workflow dùng [Super Productivity](https://super-productivity.com/) (SP) làm hệ thống task chính cho agent opencode, kèm panel herdr hiển thị task của phiên đang focus.

Repo chỉ chứa phần workflow: proxy MCP, plugin/context và command `/idea` cho opencode, skill `rpm-tasks` và mod herdr `sp-task`. [SP desktop](https://github.com/super-productivity/super-productivity), opencode và herdr-app phải được cài sẵn.

## Video demo

Demo end-to-end một task RPM: agent opencode gọi `start_task`, `complete_task`, `stop_task` qua MCP, panel herdr bên phải cập nhật theo (dòng action đang chạy tô xanh, checkbox tick dần, thời gian ghi vào task).

![Video demo: agent opencode gọi start_task, complete_task, stop_task và panel herdr cập nhật](docs/assets/e2e-agent-tour.gif)

Bản MP4 1920x1280 nét hơn (1.9 MB) nằm cạnh GIF tại `docs/assets/e2e-agent-tour.mp4`.

Video quay bằng frame `herdr-app shot`, dựng caption bằng agentshot, dùng task mẫu sạch trong project `RPM test` (đã xoá task sau khi quay).

## Yêu cầu

- Linux, [Super Productivity](https://super-productivity.com/) desktop v20.3.x ([releases](https://github.com/super-productivity/super-productivity/releases))
- opencode V2
- herdr-app đã cài và có config trong `~/.config/herdr-app`
- `node` (chạy proxy và patch herdr), `curl`
- `go` 1.22+ nếu chưa có `~/.local/bin/sp-mcp` (script build `sp-mcp` từ upstream)
- Trong SP: bật [Local REST API](https://github.com/super-productivity/super-productivity/blob/master/docs/wiki/3.01-API.md) và upload plugin MCP ([Manage Plugins](https://github.com/super-productivity/super-productivity/blob/master/docs/wiki/2.21-Manage-Plugins.md)) (2 bước tay ở dưới)

## Cài

```sh
git clone https://github.com/LeviathanST/sp-workflow.git
cd sp-workflow
./install.sh
```

Script idempotent: chạy lại không đổi gì thì báo `unchanged`, file bị ghi đè được backup vào `~/.local/state/sp-workflow/backups/<thời gian>/`.

Cờ tuỳ chọn:

```
./install.sh --dry-run
./install.sh --rebuild-sp-mcp
./install.sh --skip-opencode
./install.sh --skip-herdr
./install.sh --bin-dir <dir>
```

## Hai bước bấm trong app [Super Productivity](https://super-productivity.com/)

Không script nào làm hộ được vì cấu hình SP nằm trong IndexedDB của app:

1. Bật [Local REST API](https://github.com/super-productivity/super-productivity/blob/master/docs/wiki/3.01-API.md) trong cài đặt SP. Khi bật, SP ghi token vào `~/.config/superProductivity/local-rest-api-token`.
2. Settings -> Plugins -> Upload Plugin ([Manage Plugins](https://github.com/super-productivity/super-productivity/blob/master/docs/wiki/2.21-Manage-Plugins.md)) -> chọn:
   `sp-plugin/super-productivity-mcp-plugin-v0.2.0.zip`

Sau đó mở phiên opencode mới hoặc chạy `opencode reload`, rồi kiểm tra:

```sh
opencode mcp list
herdr-app check ~/.config/herdr-app/mods/sp-task
```

## Install script làm gì

| Thành phần | Nguồn trong repo | Đích |
|---|---|---|
| `sp-mcp` (nếu thiếu) | build từ upstream pin commit | `~/.local/bin/sp-mcp` |
| Proxy đồng hồ theo phiên | `bin/sp-mcp-proxy` | `~/.local/bin/sp-mcp-proxy` |
| Plugin opencode | `opencode/plugins/sp-awareness.ts` | `~/.config/opencode/plugins/` |
| Command `/idea` | `opencode/commands/idea.md` | `~/.config/opencode/commands/` |
| Skill RPM | `opencode/skills/rpm-tasks/SKILL.md` | `~/.config/opencode/skills/rpm-tasks/` |
| MCP server | `opencode mcp add super-productivity --global` | `opencode.jsonc` |
| Mod herdr | `herdr/mods/sp-task/` | `~/.config/herdr-app/mods/sp-task/` |
| Phím `alt-s` | `scripts/patch-herdr.mjs keys` | `~/.config/herdr-app/keys.json` |
| Cột panel (ẩn) | `scripts/patch-herdr.mjs layout` | `~/.config/herdr-app/layouts/*.json` |

Nếu layout không có node `sheet`/`main` để chèn, script bỏ qua và in cảnh báo; chèn tay object trong `herdr/patches/sp-task-column.json` cạnh `main`.

## Thành phần

- **`sp-mcp-proxy`**: proxy stdio quanh `sp-mcp`. Mỗi phiên opencode có đồng hồ riêng:
  - `start_task(taskId)` không gọi timer toàn cục của SP; proxy ghi binding `{taskId, leafId, startedAt}` (task cha theo subtask chưa xong đầu tiên như SP). Nếu `taskId` là subtask, binding vẫn lấy task cha làm `taskId` và subtask làm `leafId`, để `complete_task(subtask)` chỉ tắt đồng hồ chứ không xoá binding.
  - `stop_task` cộng thời gian đã trôi qua vào leaf task qua Local REST `POST /tasks/:id/time`, rồi tắt đồng hồ nhưng giữ binding block.
  - `get_current_task` trả task đang chạy của chính phiên.
  - `start_task` lần nữa trong cùng phiên tự flush đoạn trước rồi rebind.
  - `complete_task`, `bulk_complete_tasks`, `delete_task`, `archive_task` flush thời gian trước khi chuyển tiếp sang `sp-mcp`.
- **`sp-awareness.ts`**: mỗi lượt prompt đặt context `SP:` cho phiên (task, project, Actions `- [ ]`/`- [x]`, trạng thái đồng hồ; phiên chưa gắn task thì nhắc dùng skill `rpm-tasks` dựng draft RPM block). Mỗi request model còn có `SP-GUARD` trong system: việc trong phạm vi thì làm và gọi `start_task` nếu đồng hồ chưa chạy; việc lệch hướng hoặc task/subtask mới thì dừng, dựng draft qua skill `rpm-tasks` và chờ duyệt trước khi sửa file. Task đọc được gần nhất được cache để SP tắt vẫn còn context; session con không nhận lời nhắc ngoài một dòng.
- **`/idea`**: command biến một ý tưởng bộc phát thành note trong đúng project SP. Agent chọn project (`+Ten` trong lệnh, task phiên đang theo dõi, hoặc project hội thoại nêu rõ; không chắc thì hỏi), trình draft markdown đã viết lại, và chỉ gọi `create_note` sau khi bạn duyệt. Note không pin Today.
- **`rpm-tasks`**: skill biến yêu cầu thô thành RPM block: Result làm title, Purpose >= 5 lý do, Bridge, If-then, MAP actions là subtask (`* ` cho must), nội dung tiếng Việt, heading tiếng Anh.
- **`herdr sp-task`**: panel hiển thị task của phiên đang focus, notes, subtask checkbox bấm được (PATCH `isDone`), dòng đang chạy đồng hồ phiên tô xanh. Bật/tắt bằng `alt-s` (hoặc `layout.toggle:sp-task`).

Binding runtime nằm ở `~/.local/share/super-productivity-mcp/session-tasks.json`. Token Local REST đọc lúc chạy từ config SP, không nằm trong repo.

Tài liệu tham chiếu của SP: [website](https://super-productivity.com/), [mã nguồn](https://github.com/super-productivity/super-productivity), [API (Local REST, Plugin API)](https://github.com/super-productivity/super-productivity/blob/master/docs/wiki/3.01-API.md), [quản lý plugin](https://github.com/super-productivity/super-productivity/blob/master/docs/wiki/2.21-Manage-Plugins.md).

## Test

```sh
node --test tests/
```

`tests/sp-mcp-proxy.test.mjs` chạy proxy với Local REST giả và thư mục binding tạm; `tests/sp-awareness.test.mjs` chạy plugin với ctx và fetch giả. Không gọi Super Productivity thật. Cần Node chạy trực tiếp `.ts` (máy hiện tại Node 26).

## Dữ liệu cá nhân

Repo không chứa token, binding, task id, tên tài khoản hay layout cá nhân. Đường dẫn dùng `$HOME`/XDG; file cấu hình cá nhân của bạn (`opencode.jsonc`, `keys.json`, `layouts/*.json`) chỉ được patch cục bộ và có backup.

## Gỡ

```sh
./uninstall.sh
```

Xoá proxy, plugin opencode, command `/idea`, skill `rpm-tasks`, MCP `super-productivity` khỏi `opencode.jsonc`, mod `sp-task`, phím `alt-s` và cột `sp-task` khỏi herdr (có backup). Mặc định giữ `~/.local/bin/sp-mcp`, `~/.local/share/super-productivity-mcp` và backup; thêm `--remove-sp-mcp`, `--purge-data` nếu muốn xoá luôn. Cờ `--dry-run`, `--skip-opencode`, `--skip-herdr`, `--bin-dir` giống `install.sh`.

Còn 2 bước tay trong app SP: gỡ plugin MCP trong Settings -> Plugins và tắt Local REST API. Backup nằm ở `~/.local/state/sp-workflow/backups/`.

## Upstream

`sp-mcp` và plugin zip lấy từ [subculture-collective/super-productivity-mcp](https://github.com/subculture-collective/super-productivity-mcp) commit `1097c74ea4bdb87e688eeea4e7e92106ce519a29` (MIT, xem `sp-plugin/LICENSE.super-productivity-mcp`).
