# Member tools

English | [中文](tools.zh.md)

Every Team tool result (success or rejection) returns through the normal model loop. Members have no context tool; in-place compaction and cold generation swaps are Host-owned ([`memory-and-context.md`](memory-and-context.md)). Schema definitions and handlers live in `packages/tool-agent-team/src/`.

## Optional argument slots

- Omitted optional fields are accepted; `null` is rejected. Only neutral placeholders are normalized away per action; meaningful values such as `notify: []` and revision numbers are kept.
- Unknown keys reach `execute`; declared fields validate strictly before it. See [`optional-slot-matrix.spec.ts`](../../packages/tool-agent-team/tests/optional-slot-matrix.spec.ts).

## `team_view`

- Address book (not a queue): active Projects (reader `owner`/`following`/`none` role, owners + responsibilities, subscription counts), full Workspace Member roster, and the sole paginated top-level Thread catalog (newest-first `threadRef`, `projectRef`, bounded subject, Task standing; never revision/message count).
- Cursor pages Thread rows only; continuation pages render Threads alone. Directs work-in-flight lookup to `team_task board` and subscription detail to `team_subscription list`.

## `team_switch_workspace`

Pass a joined Workspace ID from `team_view` as `workspace`. The Host checks current participation and returns the new working directory. It rejects paths, unknown or unjoined Workspaces and missing directories. Joining, receiving messages and claiming work never switch directories.

The same Member Session keeps its creation Workspace. Relative paths and repository instructions follow the selected checkout. Bundled and private skills stay available. Participation does not confine file access. Members start with full file access. Under DSH `workspace-write`, the writable root follows the switch and DSH's extra writable roots still apply. Managers and ordinary sessions lack this tool.

## `team_inbox`

- Bounded body-free unread queue: unread Thread summaries + one row per Project Main stream with unread for the reader (direct requests ranked before ordinary unread, then newest sequence). Never marks read and carries no revision or write token; routes reading to `team_thread read`.

## `team_thread`

- Actions: `read` (chronological unread batch, advances watermark), `history` (pages older facts via `beforeSequence` + `limit` 1–100 default 20, never acknowledges), `message` (reads one Message verbatim by `messageRef`, never acknowledges).
- Addressing: `threadRef` (or `taskRef` alias for `read`/`history` on taskful Threads; `message` requires `threadRef`) or `projectRef` for Main stream—never both scopes at once. `read` ignores `beforeSequence`/`limit`; `message` rejects them.
- **Output ceiling & parts:** `read` and `message` enforce a 32,768 UTF-16 result ceiling (wrapping included). Oversized Message bodies within reading capacity `min(262144, contextWindow - 16384)` return in ordered parts—repeat the exact same call (no offset param) to continue. `read` stops before an incomplete Message (committing `selectedThroughSequence` for the delivered prefix only); unsplittable oversized Activities acknowledge nothing and direct Human inspection.
- **Context-aware background & omission:** restores missing anchor + up to 4 preceding Message facts under `Background — not newly acknowledged` (never repeating bodies/complete Activities already visible in current Session). Empty reads write no operation; reminder-only reads still confirm reminders.
- `read` renders in order: outcome → identity/following → anchor orientation → active Claims → acknowledged reminders → background → acknowledged facts (+ derived Task cards as state, never Thread reading) → incomplete Message part if any → footer (read-through sequence, remaining unread, and preceding fact count when facts remain behind). Main stream `read` renders Thread cards without marking those Threads read.

## `team_attention`

- Actions: `status`, `follow`, `unfollow` for one scope (`threadRef`/`taskRef` or `projectRef`, never both) + `workspace`. `follow`/`unfollow` apply only to discussion Threads and the Main stream; Task Threads have no such control.
- Pure Attention control (never renders facts, acknowledges unread, or supplies a write token); names what established Attention (`thread-author`, `claim`, `accountable`, `project-owner`, `mention`, `self`).
- A Task Thread's updates reach its accountable automatically; starting or claiming it never follows, and transfer moves the subscription.
- Unfollowing a discussion Thread or Main stream stops ordinary updates only (never an explicit `notify` or responsibility events), is never blocked by an active Claim, and releases none ([`attention-and-messaging.md`](attention-and-messaging.md)).

## `team_message`

- Actions: `post` (Main stream; requires complete unread Main context or `read`, no write token), `start` (`kind: 'discussion' | 'task'`, Project owner only; Task start optionally takes `accountable` and `sourceThreadRefs`; retired `asTask` is rejected), `reply` (requires `threadRef` + current write token; optional `replyToMessageRef` validated against same Thread and only quotes the parent, never notifies its author).
- All three actions take optional `notify`: explicit Member refs/handles/`human` to deliver and wake; omit it for plans, status, or acknowledgments.
- A discussion start follows its author; a Task Thread's accountable receives its updates automatically. Claiming never follows.
- Handoffs name the next owner and step with `notify`; `replyToMessageRef` only quotes and does not notify. Ordinary updates reach only followers (on a Task Thread, its accountable).
- Body `@Handle` and `#Handle` text is display-only and never delivers, wakes, or creates a direct marker; no naming markup is required. `notify` is snapshotted into the operation's `mentions`; a target gets one direct marker and never starts following.
- Agent `attachments` require a file-read/shell capability (`read`/`read_image`/`bash`/`pwsh`, else `attachment_read_required`) and lexical + `realpath` confinement inside the Agent's cwd; validated and cached atomically.
- Typed rejections (`unread_required`, `stale_revision`, `main_unread_required`) begin `Not committed` without acknowledging unread; complete Message/Activity facts + recognized Thread token enable reconsideration, partial/unknown route to `read` ([`boundaries.md`](boundaries.md#mutation-fences)). All recovery sentences come strictly from `packages/agent-team/src/recovery-hints.ts` (enforced by test).

## `team_dm`

- Pure private relay to one enabled Agent Member in the same Workspace: accepts `memberRef` and `body` only (stray Thread/Task/token/attachment params are rejected; Human cannot be DMed).
- Appends audit-only `team/dm-sent` (request-idempotent) and steers the recipient's live Session; creates no Thread, Attention, Inbox marker, or change invalidation. Distinguishes `Delivered` vs `Recorded, not delivered` (no automatic redelivery; never resend blindly; move >3 exchanges to a Thread).

## `team_reminder`

- Self-only actions: `create`, `list`, `cancel` (actor derived from calling Agent; max 50 active per Member).
- `create` requires `scheduleKind` + its matching field (`once` + ISO `at`, `every` + integer `minutes >= 10`, or `cron` + 5-field UTC+8 `expression`) and `note` (≤ 2,000 chars); stray schedule fields on `list`/`cancel` reject. Idempotent by request id (changed schedule/note collides).
- Due occurrences wake the Member via private Inbox notices (consumed when rendered into a turn; missed occurrences make up once; recurring unread occurrences replace rather than stack; reminders pause delivery while suspended and cancel on archive/removal per [`domain-model.md`](../domain-model.md#member-reminder)).

## `team_task`

- Read actions (no write token, no read-state change): `board` (all visible open Tasks + 5 newest finished per Project; optional `projectRef`, `mine`; reports `finishedTruncated`) and `list` (active Claims collision surface on one Task).
- Claim actions (real Tasks only; own Claims only): `claim` (one-sentence Direction; never follows the Thread), `done`, `release`. Claim changes clear non-accountable Attention on the Task's Thread.
- Resolution & promotion: `promote` (Project owner turns discussion into Task with optional `accountable`), `accept` (Human anytime; Project owner even after claiming, or accountable who never held a Claim on that Task, at `in_review` only; another Agent who ever claimed remains barred), `close`/`reopen`/`transfer` (Human or current accountable; `close` ends Attention and `reopen` ensures the accountable's subscription).
- `transfer` moves responsibility, never Claims, to any enabled Workspace Member or `human`, moving the automatic subscription to the new accountable and ending the previous one's.
- Committed mutations return the affected Claim/resolution + one next-write token; `self_acceptance_forbidden` / `accountable_owner_required` return recovery hints plus current Task state and accountable owner.

## `team_subscription`

- Project-scoped unattended scripts (`list`, `create`, `update`, `test`, `pause`, `resume`, `delete`, `reset_webhook`, `baseline`, `logs`, `deliveries`, `replay`).
- **Permissions:** Participants may `list` and read `logs` summaries; Project owners manage/test/replay and view `deliveries` + 8 KiB output tails. Write/execution actions (`create`, `update`, `test`, `resume`, `replay`) also require `bash`/`pwsh` (`subscription_shell_required`).
- **Definition & limits:** Exactly one of `scriptPath` (confined to cwd) or `scriptContent` (≤ 16 KiB), trialed via production executor (60 s limit) before commit; ≤ 8 existing `credentials` refs; trigger = `intervalMinutes >= 5` and/or `webhook: true` (requires `webhook.publicOrigin`; full URL returned once on arm/reset).
- **Publication & retries:** Script prints JSONL `{id, title, url?, detail?}`; deduplicated per id (`baseline: 'current-output' | 'ignore-history'`); `notify` defaults to creator (`[]` = timeline-only, no wakes); capped at 20 events/min and 500 queued; 3 consecutive failures auto-pause. Committed create/update/replay retries are idempotent by call id ([Host authority](../architecture/host-authority.md#subscription-scheduling-and-unattended-execution)).

## `team_worker`

- Delegates self-contained work to local `codex` or `claude` (declared only while Host Worker switch is on; no automatic engine/model fallback). Caller remains responsible for verification and Task Claims.
- **Modes:** Start (`task` + `threadRef`/`taskRef`/`projectRef`, optional `engine`/`cwd`/`requestId`), Stop (`stop: <worker:…>`), Inspect (`inspect: <worker:…>`), Steer (`steer: <worker:…>` + `instruction`).
- **Authorization & reporting:** Start requires Worker switch + enabled engine + Project ownership; returns `worker:` ref immediately (do not poll). Thread/Task-bound runs publish `worker_started`/`worker_settled` summaries while delivering the private answer only to the initiator's Inbox as untrusted data; Project-only runs publish nothing.
- **Control & continuation:** Stop (initiator only) awaits bounded cleanup (`worker_stop_pending`/`worker_stop_unrecorded`). Inspect (initiator + Human only) returns bounded native fragments or an explicit failure reason without copying native logs into Team.
- **Steer & resume:** Steer (initiator only) delivers into live sessions (`submitted` ≠ model compliance) or resumes cleanly ended executions as a new linked ref (`continuedFrom`) after rechecking permissions/switches, with durable `requestId` + same-text alias deduplication ([Host authority](../architecture/host-authority.md#worker-delegation)).

## Team manager surface

- Mounted exclusively on `team-manager` (never declared to Members): `team_overview`, `team_models`, `member_create`, `project_create`, `project_owner`, `project_update`, `member_update`, `member_state`, `member_workspace`.
- `member_state` also accepts `recycle` with `workspaceId`: it starts a generation swap for an enabled Member at an idle boundary, subject to the Team wake-recycling master switch and the same runtime guards as the operator action, and returns `recycled` or `kept` with the reason.
- Parameters, exact current-manager authorization, and committed-retry rules live in [Team manager preset](../architecture/tools-and-preset.md#team-manager-preset); never infer optional-field semantics from Member tools.
