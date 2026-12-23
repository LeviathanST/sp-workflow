---
name: rpm-tasks
description: Nhận yêu cầu thô của người dùng (review PR, làm feature, fix lỗi, một việc cần làm) rồi hỏi cho đủ và viết thành RPM block trong OpenTodo. Dùng khi người dùng muốn tạo hoặc sửa task/block, hoặc đưa một việc còn mơ hồ cần biến thành task rõ ràng.
---

# RPM tasks cho OpenTodo

Biến yêu cầu thô thành một RPM block rõ ràng trong OpenTodo. Không tự bịa Result, Purpose hay phạm vi. Thiếu gì hỏi người dùng đúng chỗ đó.

## Ranh giới

- Skill này lo nhận yêu cầu và viết block. Cách dùng tool OpenTodo, xếp lịch hay dọn Inbox theo skill `opentodo-mcp` của OpenTodo.
- Đọc trạng thái thật bằng MCP trước khi ghi: `list_projects`, `list_tasks`, `get_task`. Không bịa id.
- Không tạo project, label, hay đổi task khác ngoài yêu cầu khi chưa được phép.
- Không ghi gì cho tới khi người dùng xác nhận draft, trừ khi họ nói rõ "ghi luôn khỏi hỏi".

## Template một block

Một RPM block là một task trong OpenTodo:

- **Ngôn ngữ**: nội dung block viết bằng tiếng Việt (title Result, Purpose, Bridge, If-then, MAP totals, title và description của subtask). Giữ nguyên heading và nhãn mẫu tiếng Anh: `**Purpose**`, `**Bridge**`, `Impact`, `Alignment`, `Completion`, `Resonance`, `**If-then**`, `**MAP totals**`. Thuật ngữ kỹ thuật, tên file, lệnh, API, tên riêng giữ nguyên.
- **Title = Result**: một câu quan sát được, phán được xong hay chưa xong. Không viết tên chung chung.
  - Chưa đạt: `Review PR 2`
  - Đạt: `PR #2 reviewed: comments posted and review decision submitted`
- **Description** (note của task), đúng thứ tự và có dòng trống giữa các heading:

```markdown
**Purpose**

- Because ...
- So that I can ...
- ...

**Bridge**

- Resonance: 4/5. Drop the weak reason.
- Impact: the action that moves the result most
- Alignment: every action serves at least one purpose
- Completion: one sentence for what done looks like

**If-then**

If it is <time>, then <first action>.

**MAP totals**

<total> total, <must> must.
```

- **Purpose**: 5 lý do trở lên, câu kiểu "Because ..." hoặc "So that ...". Lý do phải của người dùng; 3 lý do trở lên phải chạm thật. Không bịa lý do hộ người dùng.
- **Subtask = MAP action**:
  - xếp theo tác động giảm dần, tối đa khoảng 5 action; thêm nếu thật cần thì nói rõ
  - must đánh dấu bằng `* ` ở đầu title
  - mỗi subtask có estimate riêng, ghi vào `estimate_minutes` (phút; MCP OpenTodo nhận phút, không phải ms)
  - leverage ghi vào `description` của subtask: `Leverage: ...`
  - RPM chỉ dùng một cấp subtask: subtask luôn là một MAP action, không lồng action hay bước con vào danh sách subtask. OpenTodo cho phép subtask nhiều cấp nhưng ở đây đừng lồng; action cần chia nhỏ thì tách thành nhiều subtask nếu muốn tick riêng, hoặc ghi checklist các bước trong description của subtask đó.
- **Label pipeline cũ** `now`, `next`, `queued` chỉ dùng khi người dùng đang dùng pipeline đó; không rõ thì hỏi. Không bịa label mới. `labels` của `create_tasks` nhận tên (không phân biệt hoa thường) hoặc id; nhãn chưa có thì hỏi trước khi `create_label`.
- **Project**: đọc `list_projects`, chọn project có sẵn phù hợp; chỉ tạo project mới khi người dùng đồng ý. Không dùng Inbox.

## Nhận yêu cầu và hỏi

1. Đọc kỹ yêu cầu thô. Ghi ra cái đã có và cái còn thiếu.
2. Tự đọc ngữ cảnh liên quan nếu có sẵn: project, label, task hiện tại, repo, PR, file trong phiên. Chỉ hỏi cái không suy ra được.
3. Hỏi phần thiếu, tối đa 3 câu mỗi lượt, theo thứ tự:
   1. Result / điều kiện dừng: "Xong thì cái gì đúng mà trước đó sai?" hoặc "Xong khi nào?"
   2. Phạm vi: repo, file, PR nào, không làm gì, deadline?
   3. Purpose: "Việc này quan trọng với bạn vì sao? Cho mình 3 đến 5 lý do, câu vì hoặc để."
   4. MAP: agent đề xuất action, must hay không, estimate, leverage; hỏi người dùng sửa hay xác nhận.
   5. Project, label pipeline nếu không rõ.
4. Không hỏi lại cái đã có. Không hỏi chung chung kiểu "bạn muốn gì?" khi đã có ngữ cảnh. Khi có thể, đưa phương án cụ thể để chọn.
5. Purpose thiếu thì hỏi; người dùng không muốn cung cấp thì nói block chưa đủ để ghi, không tự viết Purpose.

## Ví dụ cách hỏi

| Người dùng nói | Hỏi trước khi viết |
|---|---|
| `review PR 2` | PR nào (repo hoặc URL)? Xong là chỉ đọc và tóm tắt, hay comment từng file, hay gửi approve/request changes? Có chạy test không? Vì sao việc này quan trọng với bạn? |
| `làm feature X` | Xong thì người dùng thấy hành vi gì? Acceptance criteria? Phạm vi không làm gì? Chứng minh bằng test, build hay PR? Tốn khoảng bao lâu? |
| `fix Y` | Tái hiện thế nào? Hành vi hiện tại và hành vi đúng? Sửa ở đâu? Kiểm chứng bằng gì? Vì sao cần sửa? |

Với `review PR 2`, draft MAP thường có dạng:

```markdown
- [ ] * Đọc mô tả và diff PR (10m)
- [ ] * Chạy test hoặc kiểm tra file rủi ro (20m)
- [ ] * Viết comment và gửi review decision (10m)
```

Chỉ đưa dạng này sau khi đã hỏi đủ; không mặc định PR nào là PR số 2 ở repo hiện tại khi chưa chắc.

## Draft trước khi ghi

Hiện draft ngắn trong chat gồm: project, label, title (Result), Purpose, Bridge, If-then, danh sách action dạng checkbox `- [ ]` (kèm `*` nếu là must) và estimate, leverage, MAP totals. Hỏi: "Ghi block này không?". Người dùng sửa thì sửa draft rồi hỏi lại. Chỉ ghi sau khi họ đồng ý.

## Ghi vào OpenTodo

Sau khi duyệt:

1. Đọc `list_projects` để lấy id thật. Nhãn pipeline: dùng tên nhãn hiện có; nhãn chưa có thì hỏi trước khi `create_label`. Thiếu project thì xin phép `create_project`.
2. `create_tasks` cho block, `items` có một phần tử:
   - `title`: Result
   - `description`: markdown notes theo template trên, có dòng trống giữa các heading
   - `project_id`, `labels` (tên hoặc id của label pipeline), `estimate_minutes` tổng
   - `client_request_id` để retry an toàn
   - gửi title/description nguyên văn, không dựa vào short syntax
3. Với các action, `create_tasks` với `parent_id` là id của block, `project_id` cùng project, `title` có `* ` nếu là must, `description: "Leverage: ..."` nếu có, `estimate_minutes` riêng từng action. Truyền estimate riêng cho từng subtask; mỗi call có `client_request_id` riêng.
4. Đọc lại bằng `get_task({ id: blockId })`: `task` (title, description, project_id, labels, estimate_minutes) và `subtasks`. Kiểm tra title, description, label, estimate block, số subtask, estimate từng subtask. Báo lại ngắn gọn id và title.
5. Nếu người dùng đồng ý làm tiếp ngay, gọi `start_task(blockId)` (tool của `ot-mcp-proxy`): mở đồng hồ riêng cho phiên này, không cướp timer account của OpenTodo hay Focus session, track subtask chưa xong đầu tiên. Khi ngừng làm việc hoặc xong việc, gọi `stop_task`: thời gian ghi thành một time entry đã đóng qua REST.
6. Sửa block cũ thì `get_task` trước rồi `update_tasks({ updates: [{ id, title?, description?, labels?, estimate_minutes?, ... }] })`. Không xoá action cũ khi chưa được phép. Nếu MCP không đổi được field nào, nói rõ thay vì giả vờ đã đổi.
