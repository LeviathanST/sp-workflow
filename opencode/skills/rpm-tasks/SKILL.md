---
name: rpm-tasks
description: Nhận yêu cầu thô của người dùng (review PR, làm feature, fix lỗi, một việc cần làm) rồi hỏi cho đủ và viết thành RPM block trong Super Productivity. Dùng khi người dùng muốn tạo hoặc sửa task/block, hoặc đưa một việc còn mơ hồ cần biến thành task rõ ràng.
---

# RPM tasks cho Super Productivity

Biến yêu cầu thô thành một RPM block rõ ràng trong Super Productivity. Không tự bịa Result, Purpose hay phạm vi. Thiếu gì hỏi người dùng đúng chỗ đó.

## Ranh giới

- Skill này lo nhận yêu cầu và viết block. Xếp lịch, dọn Inbox, đổi ngày hàng loạt dùng `super-productivity-planning`; lỗi MCP, bridge, catalog dùng `super-productivity-mcp`.
- Đọc trạng thái thật bằng MCP trước khi ghi: `get_projects`, `get_tags`, `get_tasks`, `get_task`. Không bịa id.
- Không tạo project, tag, hay đổi task khác ngoài yêu cầu khi chưa được phép.
- Không ghi gì cho tới khi người dùng xác nhận draft, trừ khi họ nói rõ "ghi luôn khỏi hỏi".

## Template một block

Một RPM block là một task trong Super Productivity:

- **Ngôn ngữ**: nội dung block viết bằng tiếng Việt (title Result, Purpose, Bridge, If-then, MAP totals, title và notes của subtask). Giữ nguyên heading và nhãn mẫu tiếng Anh: `**Purpose**`, `**Bridge**`, `Impact`, `Alignment`, `Completion`, `Resonance`, `**If-then**`, `**MAP totals**`. Thuật ngữ kỹ thuật, tên file, lệnh, API, tên riêng giữ nguyên.
- **Title = Result**: một câu quan sát được, phán được xong hay chưa xong. Không viết tên chung chung.
  - Chưa đạt: `Review PR 2`
  - Đạt: `PR #2 reviewed: comments posted and review decision submitted`
- **Notes**, đúng thứ tự và có dòng trống giữa các heading:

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
  - mỗi subtask có estimate riêng, ghi vào `timeEstimate` theo ms (1 phút = 60000 ms)
  - leverage ghi vào notes của subtask: `Leverage: ...`
  - SP chỉ có một cấp subtask: subtask luôn là một MAP action, không lồng action hay bước con vào danh sách subtask. Action cần chia nhỏ thì tách thành nhiều subtask nếu muốn tick riêng, hoặc ghi checklist các bước trong notes của subtask đó.
- **Tag pipeline cũ** `now`, `next`, `queued` chỉ dùng khi người dùng đang dùng pipeline đó; không rõ thì hỏi. Không bịa tag mới.
- **Project**: chọn project có sẵn phù hợp; chỉ tạo project mới khi người dùng đồng ý.

## Nhận yêu cầu và hỏi

1. Đọc kỹ yêu cầu thô. Ghi ra cái đã có và cái còn thiếu.
2. Tự đọc ngữ cảnh liên quan nếu có sẵn: project, tag, task hiện tại, repo, PR, file trong phiên. Chỉ hỏi cái không suy ra được.
3. Hỏi phần thiếu, tối đa 3 câu mỗi lượt, theo thứ tự:
   1. Result / điều kiện dừng: "Xong thì cái gì đúng mà trước đó sai?" hoặc "Xong khi nào?"
   2. Phạm vi: repo, file, PR nào, không làm gì, deadline?
   3. Purpose: "Việc này quan trọng với bạn vì sao? Cho mình 3 đến 5 lý do, câu vì hoặc để."
   4. MAP: agent đề xuất action, must hay không, estimate, leverage; hỏi người dùng sửa hay xác nhận.
   5. Project, tag pipeline nếu không rõ.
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

Hiện draft ngắn trong chat gồm: project, tag, title (Result), Purpose, Bridge, If-then, danh sách action dạng checkbox `- [ ]` (kèm `*` nếu là must) và estimate, leverage, MAP totals. Hỏi: "Ghi block này không?". Người dùng sửa thì sửa draft rồi hỏi lại. Chỉ ghi sau khi họ đồng ý.

## Ghi vào Super Productivity

Sau khi duyệt:

1. Đọc `get_projects`, `get_tags` để lấy id thật. Thiếu project hoặc tag thì xin phép tạo.
2. `create_task` cho block:
   - `title`: Result
   - `notes`: markdown theo template trên, có dòng trống giữa các heading
   - `projectId`, `tagIds`, `timeEstimate` (ms total), `literal: true`
3. Với từng action, `create_task` với `parentId` là id của block, `title` có `* ` nếu là must, `timeEstimate` ms riêng cho action, `notes` nếu có leverage, `literal: true`. Truyền estimate riêng cho từng subtask, đừng để nó kế thừa từ parent.
4. Đọc lại bằng `get_tasks` theo project hoặc `get_task` cho block; kiểm tra title, notes, tag, estimate block, số subtask, estimate từng subtask. Báo lại ngắn gọn id và title.
5. Nếu người dùng đồng ý làm tiếp ngay, gọi `start_task(blockId)`: proxy mở đồng hồ riêng cho phiên này (không cướp timer toàn cục của SP), track subtask chưa xong đầu tiên. Khi ngừng làm việc hoặc xong việc, gọi `stop_task` để ghi thời gian đã làm vào subtask đó qua Local REST.
6. Sửa block cũ thì `get_task` trước rồi `update_task`. Không xoá action cũ khi chưa được phép. Nếu MCP không đổi được field nào (ví dụ estimate của subtask đã tạo), nói rõ thay vì giả vờ đã đổi.
