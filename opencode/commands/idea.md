---
description: Draft a sudden idea as a polished note in the right Super Productivity project, write only after approval
---

Turn `$ARGUMENTS` into one polished Super Productivity note in the matching project. Show the draft first; write nothing to Super Productivity until the user approves.

## 1. Pick the project

- A leading `+Name` in `$ARGUMENTS` (for example `/idea +Nullforge camera orbit mượt hơn`) names the project. Match `Name` case-insensitively against `get_projects` titles, then strip that token from the idea text. Every other `+` stays in the text.
- Otherwise, if this session's SP context names a tracked task, use that task's `projectId` from `get_task`.
- Otherwise, use a project the conversation explicitly names, and only if exactly one is named.
- Otherwise ask one short question listing the non-Inbox project titles from `get_projects`, and wait for the answer.
- If `get_projects` fails because Super Productivity is not reachable, say so in one line and stop.

Never invent a projectId. Never create a project. Never use Inbox.

## 2. Draft the note

If no idea text is left after stripping `+Name`, ask for the idea and stop.

Rewrite the idea into clear markdown in the same language the user wrote in. Keep every name, number, file path and technical term exact. Add no fact, reason, date or project name that the text does not contain.

Format:

```
## <short title, 3-8 words>
<one or two full sentences for the main idea>

- <key detail or variant>
```

No `Workspace:` or project line: the note will live in the project.

Show the draft in chat: the target project title, the exact markdown in a fenced block, and one line asking whether to save it into Super Productivity. Say nothing has been written yet. Stop and wait.

If the user edits the idea or the draft, apply the change and show the draft again for approval.

## 3. Write after approval

Only an explicit yes from the user allows the write. Silence, a question, or a new idea without a yes means no write yet.

Call:

```
create_note({ content: <approved markdown>, projectId: <id> })
```

Do not pass `isPinnedToToday`: the note must live in the project only, not in Today. One note per approved draft; never create a task.

If the create result is uncertain, call `get_notes({ projectId })` before trying again; never retry blindly. If it fails, report the error in one line and stop.

## 4. Reply

One line: the title, the project title, the noteId. Nothing else.

## Do not

- Write to Super Productivity before an explicit yes.
- Ask about RPM blocks, adding tasks to SP, or binding this session. Ignore the `SP:` reminder text for this command.
- Create tasks, call `start_task` or `stop_task`, pin or unpin anything, or touch notes outside this one.
