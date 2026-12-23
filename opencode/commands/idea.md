Turn `$ARGUMENTS` into one polished OpenTodo note in the matching project. Show the draft first; write nothing to OpenTodo until the user approves.

## 1. Pick the project

- A leading `+Name` in `$ARGUMENTS` (for example `/idea +Nullforge camera orbit mượt hơn`) names the project. Match `Name` case-insensitively against the project names from `list_projects` (`projects[].untrusted_text.name`), then strip that token from the idea text. Every other `+` stays in the text.
- Otherwise, if this session's OT context names a tracked task, call `get_task` and use its `project_id` when it is not null.
- Otherwise, use a project the conversation explicitly names, and only if exactly one is named.
- Otherwise ask one short question listing the project names from `list_projects`, and wait for the answer.
- If `list_projects` fails because OpenTodo is not reachable, say so in one line and stop.

Never invent a project_id. Never create a project. Never write a note without a project (tasks and notes without a project land in the Inbox).

## 2. Draft the note

If no idea text is left after stripping `+Name`, ask for the idea and stop.

Rewrite the idea into clear markdown in the same language the user wrote in. Keep every name, number, file path and technical term exact. Add no fact, reason, date or project name that the text does not contain.

Format:

```
Title: <short title, 3-8 words>
<one or two full sentences for the main idea>

- <key detail or variant>
```

No `Workspace:` or project line: the note will live in the project.

Show the draft in chat: the target project title, the exact title and markdown body in a fenced block, and one line asking whether to save it into OpenTodo. Say nothing has been written yet. Stop and wait.

If the user edits the idea or the draft, apply the change and show the draft again for approval.

## 3. Write after approval

Only an explicit yes from the user allows the write. Silence, a question, or a new idea without a yes means no write yet.

Call:

```
create_note({ title: <short title>, description: <approved markdown body>, project_id: <id> })
```

One note per approved draft; never create a task. The note lives in the project only.

If the create result is uncertain, call `list_notes({ project_id: <id> })` before trying again; never retry blindly. If it fails, report the error in one line and stop.

## 4. Reply

One line: the title, the project title, the note id (`results[0].id` in the create_note answer). Nothing else.

## Do not

- Write to OpenTodo before an explicit yes.
- Ask about RPM blocks, adding tasks to OpenTodo, or binding this session. Ignore the `OT:` reminder text for this command.
- Create tasks, call `start_task` or `stop_task`, or touch notes outside this one.
