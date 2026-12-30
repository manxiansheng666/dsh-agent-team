# Tools and preset

English | [中文](tools-and-preset.zh.md)

This page owns tool rosters, preset composition, and model-guidance placement. [Host authority](host-authority.md) owns runtime permissions and lifecycle; [Collaboration tools](../team-collaboration/tools.md) owns individual call contracts.

## Member preset

- `team-member` in `cordis.patch.yml` is the sole Member composition (isolated under `isolate: { agentPresets: true }`). It adds coding capabilities, Team tools/guidance, Workspace instructions, bounded private memory, and [Workspace rules](../team-collaboration/memory-and-context.md#workspace-rules). Ordinary Sessions never receive Team prompts, tools, or memory.
- Members keep a Task open for outstanding checks; if only the Human can complete acceptance, the accountable hands it back with evidence. This guidance leaves Host permissions unchanged.
- Tool schemas, system-prompt guidance, and on-demand skills are separate input layers; a nested preset group isolates Team's skills registry and router.
- `tool-fs` explicitly pins `applyPatch: false` (`shipping.spec.ts` asserts this) so `edit` remains the sole file-modification tool even if Host defaults change.

### Execution baseline and extra grants

- Every Member starts restricted (`member-tool-policy.ts`) to its preset baseline including `team_switch_workspace`; `capabilities.tools.allow` only narrows that baseline.
- Profile-wide `extraToolGrants` (`member-tool-grants.ts`) grants exact registered Host tool names across all Members without mounting plugins or enabling built-in capabilities. Team tools, `working_directory`, `team_worker`, and DSH's four tree-local shared-task tools are reserved/excluded.
- Host reads grants synchronously at `turn/start` and refreshes step declarations in `agent/pre-step`. Inherited tools are hidden via `tools.restrict()`; ungranted Agent-scope registrations stay schema-visible but are named denied in `team:tool-availability` and blocked by the execution guard.
- Failed grant-policy installation tightens to the no-grant baseline; if that fails too, `agent/pre-step` refuses the turn before any model call.

### Limits of public extension points

- Public Harness hooks cannot fully filter prompts from other installed plugins (e.g. subagent-control's `subagent:identity`, official Agent Teams' `team:policy`) or prevent later assembly middleware from modifying results.

### Tool roster and registration

`cordis.patch.yml` `only` lists (`check:guardrails` + `shipping.spec.ts`) and `member-tool-policy.ts` / `manager-tool-policy.ts` enforce exact per-preset subsets:

| preset | Team tools |
| --- | --- |
| `team-member` | `team_view`, `team_inbox`, `team_thread`, `team_message`, `team_task`, `team_attention`, `team_dm`, `team_subscription`, `team_reminder`, `team_switch_workspace`, `team_worker` (only while Host Worker switch is on) |
| `team-manager` | `team_overview`, `team_models`, `member_create`, `member_update`, `member_state`, `member_workspace`, `project_create`, `project_owner`, `project_update` |

- Every `cordis.patch.yml` `name:` must be a Host package or this bundle's exported subpath (never a nested dependency; external installs break).
- Tools live in `packages/tool-agent-team/src/` (`index.ts`, `member-tools.ts`, `manager-tools.ts`, `subscription.ts`, `worker-tool.ts`). Explicit `only` lists keep hidden tools out of model schemas; unknown names fail fast.
- Web Client is the sole Human control surface. Members have no context tool: `member-compaction-engine.ts` wraps `BasicCompactionEngine`, while Host owns generation swaps.

## Team manager preset

- `team-manager` (`cordis.patch.yml`) composes a separate isolated coding surface for the [Team manager](../domain-model.md#team-manager) Session, omitting Member context/time/memory/compaction-adapter, Worker/rollover policy, and Member `extraToolGrants`.
- Its explicit Host integrations are the manager-only `managerToolGrants` list, the `managerHostSkillProviders` allowlist, and the Host skill bridge (`manager-host-skills.ts`).
- `managerToolGrants` (`manager-tool-grants.ts`) admits exact registered Host tool names and trailing-`*` prefixes (e.g. `mcp__openviking__*`) only to the manager. It never reuses Member grants; Team tools and reserved names remain excluded. Grants refresh at the manager's `agent/pre-step` so late-registered MCP tools appear later.
- Runs at `danger-full-access` with a data red line: under `$DSH_HOME`, read/write only the active Workspace's `agent-team/workspaces/<sanitizedId>/manager/` directory, the shared `agent-team/manager/skills/` directory, curated `agent-team/workspaces/` rules, and confirmed Member private assets—never Host SQLite files, and Member Sessions only via the canonical read-only reader.

### Directory reads and management writes

- **Reads:** `team_overview` (bounded directory plus `sessionEvidence` and `impact`, without message bodies or credentials) and `team_models` (reads Session controller catalog; excludes `team-manager` from `memberPresets`).
- **Writes:** `member_create`, `member_update` (partial merge inside ledger lock; reports `applied`/`deferred:*`/`failed:*`), `member_state` (`suspend`/`resume`/`archive`/`recover`), `member_workspace` (`join`/`leave` non-default Workspace), `project_create`, `project_owner` (`add`/`update`/`remove` responsibility), `project_update` (partial edit or `archive` with cleanup warnings).
- `member_state` `recycle` names a Workspace and starts a generation swap under the wake-recycling switch and runtime guards, returning `recycled` or `kept`.
- Every write rides the Host's serialized ledger path with `requestId` idempotency (changed params collide). The isolated registry defaults to `team-member`.

- Before suspension or archival, read `team_overview` with the Member ref across Workspaces. For withdrawal, use only the target Workspace's rows. `impact` flags Projects losing their last enabled Agent owner and active subscriptions losing their last responsive Agent. It distinguishes a remaining Human, suspended-only recipients, or none.
- Each Project's `returningTaskNumbers` lists open Tasks returning to the Human on archive or withdrawal. Numbers are local to the Project, even if another owner remains. Suspension keeps responsibility with the Member.
- Suspension retains delivery markers. For a suspended Member the preview flags the last remaining Agent grant or address. Paused subscriptions and deliberate empty recipient lists are excluded. The preview has no effect.

### Current-manager authorization

- All nine handlers check current-manager Agent identity (never `ownsSession`, which matches retired lineage). Writes authorize at the tool gate and inside the ledger's serialized `authorize` hook (`recover` re-checks inside the Member lifecycle critical section); `recycle` starts the operator generation swap under its master switch and runtime guards.
- `manager-tool-policy.ts` restricts execution to `team-manager` preset definitions plus tools admitted by `managerToolGrants`, without any directory switch; `addMember` accepts only `team-member`. Client hiding is presentation only ([Client boundary](client-and-remote.md#client-plugin-and-slot-composition)).

## Persona and core skills

- Resident persona (`cordis.patch.yml` `persona.prefix`, budgeted by `shipping.spec.ts`) holds cross-tool rules only; tool schemas hold parameter shapes; rejections hold recovery (`recovery-hints.ts`); bundled skills hold deep reference.
- Dynamic `team:project-owner` (`project-owner-guidance.ts`, mounted at `TEAM_POLICY`) activates while the Member owns ≥ 1 active Project and toggles its Worker paragraph with the Host Worker switch; survives compaction.
- **Member core skills (`packages/agent-team/core-skills/`):** `team-domain-model`, `member-memory-manager`, `member-skill-manager`, `project-subscriptions`.
- **Manager skills (`packages/agent-team/manager-skills/`, strictly isolated from Member catalog):** `team-management-guide`, `team-operations`, `team-event-loops`, `manager-domain-model`, `manager-memory`, `manager-session-evidence` (ships the canonical read-only Session reader referenced by `team_overview`'s `sessionEvidence`).
- The manager catalog bridges Host skill providers named in `managerHostSkillProviders` through `manager-host-skills.ts`; manager skills win same-name ties.
- `npm run check:core-skills` gates front matter, descriptions, 7,850-char prompt budgets, and internal links across both roots.
