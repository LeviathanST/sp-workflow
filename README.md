# todo-workflow

Workflow dùng [OpenTodo](https://open-todo.app/) làm hệ thống task chính cho agent opencode, kèm panel herdr hiển thị task của phiên đang focus.

Repo chỉ chứa phần workflow: proxy MCP, awareness plugin, command `/idea` cho opencode, skill `rpm-tasks` và skill `opentodo-mcp` (upstream), mod herdr `ot-task`. OpenTodo server, opencode và herdr-app phải được cài sẵn.

## Yêu cầu

- Linux, OpenTodo server chạy được và reachable (kiểm tra ở v1.26.0, Docker hoặc binary)
- opencode V2
- herdr-app đã cài và có config trong `~/.config/herdr-app`
- `node` (chạy proxy và patch script), `curl` (herdr mod gọi REST API)
- Trong OpenTodo: bật MCP và tạo token cho agent:
  - Settings -> AI -> AI apps -> **AI apps may connect**
  - muốn agent ghi: bật **AI may change tasks** (owner) và **Let AI apps and agents change my tasks** (tài khoản của bạn)
  - tạo token với scope **agent** (**Can make changes**) và lưu vào file, ví dụ:
    ```sh
    install -d -m 700 ~/.config/opentodo
    (umask 077; printf '%s' 'ot_...' > ~/.config/opentodo/opencode-token)
    ```

## Cài

```sh
git clone https://github.com/LeviathanST/todo-workflow.git
cd todo-workflow
./install.sh --url http://127.0.0.1:8090
```

Script idempotent: chạy lại không đổi gì thì báo `unchanged`, file bị ghi đè được backup vào `~/.local/state/todo-workflow/backups/<thời gian>/`.

Cờ tuỳ chọn:

```
./install.sh --dry-run
./install.sh --url http://127.0.0.1:8090
./install.sh --token-file ~/.config/opentodo/opencode-token
./install.sh --skip-opencode
./install.sh --skip-herdr
./install.sh --bin-dir <dir>
./install.sh --previous-repo /path/to/old-checkout   # bỏ entry của checkout cũ khi đổi sang repo mới
```

Không truyền `--url` thì lấy URL trong `~/.config/todo-workflow/config.json` nếu có, không thì mặc định `http://127.0.0.1:8080`.

Sau khi cài, mở phiên opencode mới hoặc chạy `opencode reload`, rồi kiểm tra:

```sh
opencode mcp list
herdr-app check ~/.config/herdr-app/mods/ot-task
```

## Install script làm gì

| Thành phần | Nguồn trong repo | Đích |
|---|---|---|
| Config workflow | `install.sh` | `~/.config/todo-workflow/config.json` (`url`, `tokenFile`, `dataDir`) |
| Proxy đồng hồ theo phiên | `bin/ot-mcp-proxy` | `~/.local/bin/ot-mcp-proxy` |
| Plugin opencode | `opencode/plugins/ot-awareness/` | `opencode.jsonc` `plugins` (path vào repo) |
| Command `/idea` | `opencode/commands/idea.md` | `opencode.jsonc` `commands.idea` (`template` dùng `{file:...}`) |
| Skill RPM + skill upstream | `opencode/skills/` | `opencode.jsonc` `skills` (path vào repo) |
| MCP server | `opencode mcp add opentodo --global -- .../ot-mcp-proxy` | `opencode.jsonc` |
| Mod herdr | `herdr/mods/ot-task/` | `~/.config/herdr-app/mods/ot-task/` |
| Phím `alt-s` | `scripts/patch-herdr.mjs keys` | `~/.config/herdr-app/keys.json` |
| Cột panel (ẩn) | `scripts/patch-herdr.mjs layout` | `~/.config/herdr-app/layouts/*.json` |

Script bỏ entry MCP của workflow cũ và, khi có `--previous-repo`, bỏ các entry trỏ vào checkout cũ. Bản copy cũ trong `~/.config/opencode` bị xoá khi cài, vì plugin copy cạnh path sẽ load hai lần. `scripts/patch-opencode-config.mjs` sửa `opencode.jsonc` tại chỗ và giữ nguyên comment.

Nếu layout không có node `sheet`/`main` để chèn, script bỏ qua và in cảnh báo; chèn tay object trong `herdr/patches/ot-task-column.json` cạnh `main`.

## Thành phần

- **`ot-mcp-proxy`**: proxy stdio đứng trước MCP HTTP của OpenTodo (`<url>/mcp`). Mỗi phiên opencode có đồng hồ riêng, không đụng timer account hay Focus session:
  - Thêm ba tool: `start_task(taskId)`, `stop_task()`, `get_current_task()`.
  - `start_task` ghi binding `{taskId, leafId, startedAt}`; task cha theo subtask chưa xong đầu tiên (xếp theo `position`). Nếu `taskId` là subtask, binding vẫn lấy task cha làm `taskId` và subtask làm `leafId`, để `complete_tasks(subtask)` chỉ tắt đồng hồ chứ không xoá binding.
  - `stop_task` ghi phần thời gian đã trôi qua thành một time entry đã đóng qua `POST /api/v1/time-entries` (`taskId`, `startedAt`, `endedAt`), rồi tắt đồng hồ nhưng giữ binding block.
  - `start_task` lần nữa trong cùng phiên tự ghi đoạn trước rồi rebind.
  - `complete_tasks` và `trash_tasks` ghi thời gian trước khi chuyển tiếp sang OpenTodo.
  - Tool khác của OpenTodo được chuyển tiếp nguyên vẹn.
- **`ot-awareness`**: mỗi lượt prompt đặt context `OT:` cho phiên (task, project, Actions `- [ ]`/`- [x]`, trạng thái đồng hồ; phiên chưa gắn task thì nhắc dùng skill `rpm-tasks` dựng draft RPM block). Mỗi request model còn có `OT-GUARD` trong system: việc trong phạm vi thì làm và gọi `start_task` nếu đồng hồ chưa chạy; việc lệch hướng hoặc task/subtask mới thì dừng, dựng draft qua skill `rpm-tasks` và chờ duyệt trước khi sửa file. Task đọc được gần nhất được cache để OpenTodo tắt vẫn còn context; session con không nhận lời nhắc ngoài một dòng.
- **`/idea`**: command biến một ý tưởng bộc phát thành note trong đúng project OpenTodo. Agent chọn project (`+Ten` trong lệnh, task phiên đang theo dõi, hoặc project hội thoại nêu rõ; không chắc thì hỏi), trình draft markdown đã viết lại, và chỉ gọi `create_note` sau khi bạn duyệt.
- **`rpm-tasks`**: skill biến yêu cầu thô thành RPM block trong OpenTodo: Result làm title, Purpose >= 5 lý do, Bridge, If-then, MAP actions là subtask (`* ` cho must), estimate bằng `estimate_minutes`, nội dung tiếng Việt, heading tiếng Anh. Hướng dẫn dùng tool OpenTodo theo skill `opentodo-mcp`.
- **`opentodo-mcp`**: skill upstream của OpenTodo (`opencode/skills/opentodo-mcp/SKILL.md`), nguồn ghi ở `UPSTREAM.md`.
- **`herdr ot-task`**: panel hiển thị task của phiên đang focus, notes, subtask checkbox bấm được (`PATCH` `completed_at`), dòng đang chạy đồng hồ phiên tô xanh. Bật/tắt bằng `alt-s` (hoặc `layout.toggle:ot-task`).

Binding runtime nằm ở `~/.local/share/todo-workflow/session-tasks.json`. URL, token file và data dir nằm ở `~/.config/todo-workflow/config.json`; token không nằm trong repo.

Tài liệu OpenTodo: [MCP](https://open-todo.app/docs/mcp/), [API](https://open-todo.app/developers/docs/api/), [CLI](https://open-todo.app/docs/cli/), [Claude Code plugin](https://open-todo.app/docs/claude/).

## Test

```sh
node --test tests/
```

`tests/ot-mcp-proxy.test.mjs` chạy proxy với OpenTodo REST giả và thư mục binding tạm; `tests/ot-awareness.test.mjs` chạy plugin với ctx và fetch giả; `tests/patch-opencode-config.test.mjs` kiểm tra sửa JSONC. Không gọi OpenTodo thật. Cần Node chạy trực tiếp `.ts` (máy hiện tại Node 26).

## Dữ liệu cá nhân

Repo không chứa token, binding, task id, tên tài khoản hay layout cá nhân. Đường dẫn dùng `$HOME`/XDG; file cấu hình cá nhân của bạn (`opencode.jsonc`, `keys.json`, `layouts/*.json`) chỉ được patch cục bộ và có backup.

## Gỡ

```sh
./uninstall.sh
```

Xoá `ot-mcp-proxy`, gỡ `skills`, `plugins`, `commands.idea` và MCP `opentodo` khỏi `opencode.jsonc` (kèm bản copy cũ trong `~/.config/opencode` nếu còn), xoá mod `ot-task`, phím `alt-s` và cột `ot-task` khỏi herdr (có backup), xoá `~/.config/todo-workflow/config.json`. Mặc định giữ `~/.local/share/todo-workflow` và backup; thêm `--purge-data` nếu muốn xoá luôn binding. Cờ `--dry-run`, `--skip-opencode`, `--skip-herdr`, `--bin-dir` giống `install.sh`.

OpenTodo server và dữ liệu của nó không bị đụng; token trong OpenTodo vẫn dùng được cho tới khi bạn revoke (Settings -> Integrations -> API tokens). Backup nằm ở `~/.local/state/todo-workflow/backups/`.

## Upstream

`opencode/skills/opentodo-mcp/SKILL.md` lấy từ [OpenTodoApp/OpenTodo](https://github.com/OpenTodoApp/OpenTodo) tag `v1.26.0` (AGPL-3.0, xem `opencode/skills/opentodo-mcp/UPSTREAM.md`).
