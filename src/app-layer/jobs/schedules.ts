/**
 * Job Schedules — BullMQ Repeatable Job Definitions
 *
 * Defines the cron patterns and repeatable options for every scheduled job.
 * These are registered once by `scripts/scheduler.ts` and then BullMQ
 * automatically enqueues jobs at the specified cadence.
 *
 * Schedule semantics (preserved from legacy cron docs/comments):
 *   - automation-runner:       every 15 min (control check scheduling)
 *   - daily-evidence-expiry:   daily at 06:00 UTC (sweep + outbox)
 *   - notification-outbox-flush: every 10 min (drain the email outbox)
 *   - audit-outbox-flush:      every 5 min (replay queued audit entries)
 *   - module-outbox-dispatch:  every minute (publish committed module events)
 *   - module-agent-run-results: every minute (tell a module how the agent's run it asked for ended)
 *   - module-weekly-numbers:   Mondays at 04:45 UTC (the PM module's last whole week, as numbers on the metrics)
 *   - task-reminder-dispatch:  every minute (send due module task reminders)
 *   - task-reminder-rebuild:   daily 03:40 UTC (re-derive waiting task reminders)
 *   - module-automation-sweep-dispatch: every 4 hours at :25 UTC (each module's rule sweep per workspace)
 *   - module-subscription-lifecycle: daily 07:35 UTC (card payments compared with Stripe + module term notices + ending subscriptions left read-only)
 *   - data-lifecycle:          daily at 03:00 UTC (purge + retention)
 *   - policy-review-reminder:  daily at 08:00 UTC (overdue review audit)
 *   - task-due-notification:   daily at 08:00 local (NOTIFICATIONS_TZ) (in-app task deadline reminders)
 *   - evidence-request-due-notification: daily at 08:05 local (NOTIFICATIONS_TZ) (in-app evidence request deadline reminders)
 *   - evidence-request-release: hourly 08:02-20:02 local (NOTIFICATIONS_TZ) (drafts opened on their release date)
 *   - client-request-digest: Mondays at 08:10 local (NOTIFICATIONS_TZ) (the client users' weekly summary email)
 *   - company-papers-sweep:    daily at 08:15 local (NOTIFICATIONS_TZ) (company papers: overdue bells, papers nobody looks after)
 *   - retention-sweep:         daily at 04:00 UTC (evidence archival)
 *   - notification-dispatch:   daily at 07:00 UTC (single-pass: monitors + digest dispatch)
 *
 * IMPORTANT: deadline-monitor, evidence-expiry-monitor, and vendor-renewal-check
 * are NOT scheduled independently. They run as part of notification-dispatch
 * to prevent duplicate database scans. They remain registered in the executor
 * registry for ad-hoc/CLI/API use.
 *
 * Times are UTC unless the entry sets a `tz`. BullMQ uses standard
 * cron syntax and evaluates the `pattern` in `tz` when supplied.
 *
 * Idempotency: do NOT rely on BullMQ's deterministic-jobId dedupe as the
 * exactly-once guarantee. `queue.ts` sets `removeOnComplete: 500`, so once a
 * completed job is evicted from the retained set its jobId is reusable and the
 * same logical occurrence CAN be enqueued twice — jobId dedupe holds only
 * WITHIN the retention window. Every job whose double-fire would be visible is
 * instead made durably idempotent at the work layer (e.g. the per-day
 * `dedupeKey` unique index on notification outbox rows, the conditional
 * `updateMany` claims in the schedulers). Any new scheduled job that must never
 * double-fire MUST carry its own durable idempotency key, not lean on the jobId.
 *
 * @module app-layer/jobs/schedules
 */
import type { JobName } from './types';
import { env } from '@/env';

export interface ScheduleDefinition {
    /** Job name — must match a key in JobPayloadMap */
    name: JobName;
    /** Cron pattern — evaluated in `tz` if set, otherwise UTC */
    pattern: string;
    /**
     * IANA timezone the cron `pattern` is evaluated in (DST-aware).
     * Omit for UTC. Passed straight into the BullMQ repeat options.
     */
    tz?: string;
    /** Human-readable description */
    description: string;
    /** Default payload for the repeatable job */
    defaultPayload: Record<string, unknown>;
    /** BullMQ repeat options */
    options?: {
        /** Timezone (default: UTC) */
        tz?: string;
        /** Max runs (undefined = forever) */
        limit?: number;
    };
}

/**
 * All scheduled jobs in the system.
 * Used by `scripts/scheduler.ts` to register repeatable jobs.
 */
export const SCHEDULED_JOBS: ScheduleDefinition[] = [
    {
        // FIRST deliberately, and on the shortest cadence in this file. This
        // job's only purpose is to give the worker something to complete on an
        // otherwise quiet queue, so `worker.on('completed')` fires and the
        // heartbeat key stays fresh — see `jobs/worker-heartbeat.ts`.
        //
        // The executor has existed in `executor-registry.ts` since the queue
        // was built and NOTHING HAD EVER DISPATCHED IT: it returned 'pong' to
        // nobody. That is why a wedged worker was invisible.
        //
        // 2 minutes against an 8-minute TTL = four missed beats before the
        // container reports unhealthy. Changing this cron without changing the
        // TTL reddens `tests/guards/worker-heartbeat-wiring.test.ts`, which
        // parses the number out of this very line.
        name: 'health-check',
        pattern: '*/2 * * * *',   // every 2 minutes
        description: 'Drive the worker heartbeat: completing this job is what proves the worker is consuming, not merely running. Read jobs/worker-heartbeat.ts before changing the cadence — the TTL is derived from it.',
        defaultPayload: {},
    },
    {
        name: 'automation-runner',
        pattern: '*/15 * * * *',  // every 15 minutes
        description: 'Execute scheduled automation/integration checks for controls',
        defaultPayload: {},
    },
    {
        name: 'sla-monitor',
        pattern: '*/5 * * * *',   // every 5 minutes
        description: 'Detect automation executions that breached their rule SLA window and fire the breach action',
        defaultPayload: {},
    },
    {
        name: 'agent-run-reaper',
        // Hourly, at :37. Off the hour and off every quarter, so it does not
        // land with the `*/15` automation tick, the `*/5` SLA monitor or the
        // on-the-hour jobs. Hourly rather than daily because the thing it
        // settles is a run that is already an hour past its own wall-clock cap:
        // waiting until tomorrow would leave an agent reading as busy for a day.
        pattern: '37 * * * *',
        description: 'Settle agentic workflow runs left RUNNING by an executor that died (pod eviction, OOM, rolling deploy). Each agent and each run is isolated, so one bad row does not stop the sweep; runs waiting on a human (AWAITING_APPROVAL / PAUSED) are never touched.',
        defaultPayload: {},
    },
    {
        name: 'a2a-push-delivery',
        // Every minute (owner decision, 2026-12-06): a push is how a peer learns
        // its task moved without polling, so a minute is the latency it is
        // promised. A run with nothing due reads one indexed page and stops.
        pattern: '* * * * *',
        description: 'Send the A2A push notifications that are due: each task status change on a run a pinned peer subscribed to, signed with the workspace A2A key, to the push URL saved for that peer. Three attempts, then given up; tasks/get still answers.',
        defaultPayload: {},
    },
    {
        name: 'agent-365-telemetry-export',
        // Every two minutes: telemetry is for a security reviewer reading
        // Defender, where a few minutes' latency is invisible, and each sweep
        // makes up to three Microsoft requests per run it sends. A sweep with
        // nothing due reads one indexed page and stops.
        pattern: '*/2 * * * *',
        description: 'Send queued agent runs to Microsoft Agent 365 observability for workspaces whose owner opted in: spans built from stored rows, each text scanned, posted with the agent identity\'s own token, settled from the per-sink answer. Transient failures back off; the opt-in turned off cancels what waits.',
        defaultPayload: {},
    },
    {
        name: 'agent-365-message-reply',
        // Every minute: a person who wrote to an agent in Teams is waiting for
        // the answer, and a sweep with nothing due reads one indexed page and
        // stops. While replies are switched off it only settles rows HELD.
        pattern: '* * * * *',
        description: 'Send the replies Teams and Outlook messages to an Agent 365 agent are owed: a fixed sentence for a refused message, or the settled run\'s answer (scanned), its waiting proposals and a link to the run, posted with the agent identity\'s own Bot Framework token to an allowed Microsoft host. Held while replies are switched off; expired after an hour; transient failures back off.',
        defaultPayload: {},
    },
    {
        name: 'module-maintenance-dispatch',
        // Nightly at 03:25 UTC (Islestone module A2d): each module's nightly
        // jobs, once a day for every live workspace holding the module. The
        // module job's own admission is asked again when it runs.
        pattern: '25 3 * * *',
        description: "Enqueue each module's nightly jobs (the PM purge and sort-key rebalance) once a day for every live workspace holding the module.",
        defaultPayload: {},
    },
    {
        name: 'module-quarter-hour-dispatch',
        // Every quarter of an hour (Islestone module A18a). A module's job
        // names the deployment switch that opens it; with every one closed a
        // pass reads the environment and stops.
        pattern: '*/15 * * * *',
        description: "Enqueue each module's quarter-hour jobs (the PM calendar sync) for every live workspace holding the module, while the deployment has opened them.",
        defaultPayload: {},
    },
    {
        name: 'module-outbox-dispatch',
        // Every minute (Inflect Business P02.3b): a module's event becomes
        // queued work within a minute of its change committing. A pass with
        // nothing to publish reads one indexed page, counts the rows written
        // under newer rules, and stops.
        pattern: '* * * * *',
        description: 'Publish committed module (CRM/ERP) events to their consumer jobs, once, while the workspace holds the module; hold back the rest with a reason; report published events never consumed; delete consumed events after 30 days.',
        defaultPayload: {},
    },
    {
        name: 'module-agent-run-results',
        // Every minute (Islestone module 6.3c): whoever handed a record to an
        // agent is looking at it for the answer. A sweep with nothing due reads
        // one page of a partial index and stops.
        pattern: '* * * * *',
        description: 'Tell each module how the agents\' runs it asked for ended: the answer (scanned), or that it was withheld, stopped or failed, and what the run queued for approval; close unheard the requests of a workspace that no longer holds the module; retry a module that throws with back-off for about a day; delete requests closed 90 days ago.',
        defaultPayload: {},
    },
    {
        name: 'module-weekly-numbers',
        // Mondays at 04:45 UTC (Islestone module 9.1): the week before has ended,
        // and the count is done before people start. Moving it leaves a gap or an
        // overlap in the panels, which read six days back.
        pattern: '45 4 * * 1',
        description: "Count the PM module's last whole week over every workspace that holds it (items created and finished, people active, agents' proposals approved and refused, how far forecasts were off) and set the numbers on the metrics. Names no workspace and no person, stores nothing, sends nothing.",
        defaultPayload: {},
    },
    {
        name: 'task-reminder-dispatch',
        // Every minute (Inflect Business P05.3): a reminder is planned an hour
        // before a timed deadline, so a minute late is the most it may be. A
        // pass with nothing due reads one indexed page and stops.
        pattern: '* * * * *',
        description: 'Send the module task reminders whose time has come, as in-app notices, one per task, due version and channel, each decided again as its recipient: only the current assignee, only the current due version, never after the deadline, never inside their quiet hours. External email stays off.',
        defaultPayload: {},
    },
    {
        name: 'task-reminder-rebuild',
        // Daily at 03:40 UTC, off the hour and clear of the 03:00 identity
        // sync: re-derive waiting reminders from the current task versions,
        // which catches a person removed from a workspace or a module key
        // withdrawn, and repairs the rows after dispatch was paused.
        pattern: '40 3 * * *',
        description: 'Re-derive every waiting module task reminder from the tasks as they now are, as each assignee: plan the ones missing, re-time the ones whose person changed zone or quiet hours, and decline those of a person who left or no longer reads the module.',
        defaultPayload: {},
    },
    {
        name: 'module-automation-sweep-dispatch',
        // Every four hours at :25 UTC (Inflect Business P11.3a): off the hour
        // and the `0 */4` SharePoint fan-out, clear of the `*/15` automation
        // tick. An idle-deal rule counts in days, so four hours is the most a
        // follow-up waits after its deal crosses the threshold.
        pattern: '25 */4 * * *',
        tz: 'UTC',
        description: 'Enqueue one automation sweep per workspace and module with an enabled module rule (CRM\'s idle-deal rule). Each sweep emits the module\'s own event on the automation bus for the deals due a follow-up; the module\'s action decides again before it creates one.',
        defaultPayload: {},
    },
    {
        name: 'module-subscription-lifecycle',
        // Daily at 07:35 UTC (Inflect Business P12.2c): off the hour, after
        // the 07:00 notification dispatch, and inside the working morning in
        // Europe, when an owner told a trial ends can act on it. A term moves
        // by the day, so once a day is enough.
        pattern: '35 7 * * *',
        tz: 'UTC',
        description: 'Record what an organization pays for by card and no Stripe webhook brought (hosted deployments; paused by the plan-change brake), then end every module subscription left read-only 30 days after its grace whose payment is not held, as a LIFECYCLE ENDED event through the one writer (paused by the plan-change brake; nothing is deleted), then tell the owners and admins of each workspace given a module what its term is doing: a trial ending, a grace running, read-only, suspended, ended, the export closing.',
        defaultPayload: {},
    },
    {
        name: 'sharepoint-delta-sync-dispatch',
        pattern: '0 */4 * * *',   // every 4 hours
        description: 'Fan out a SharePoint delta sync per enabled connection (auto-import changed evidence files)',
        defaultPayload: {},
    },
    {
        name: 'sharepoint-subscription-renew',
        pattern: '0 2 * * *',     // daily at 02:00 UTC
        description: 'Renew active SharePoint policy Graph change-notification subscriptions before they expire',
        defaultPayload: {},
    },
    {
        name: 'cloud-posture-collect-dispatch',
        // 01:20 UTC, and each part of that is load-bearing:
        //   - BEFORE daily-evidence-expiry (06:00) and notification-dispatch
        //     (07:00), so a batch is consumed the same day rather than waiting
        //     ~21h;
        //   - OUTSIDE 02:00-06:00, already carrying sharepoint-subscription-
        //     renew, risk-snapshot, vendor-monitoring, identity-sync,
        //     hris-sync and retention-sweep;
        //   - OFF the hour, dodging the hourly job, the `0 */4` SharePoint
        //     fan-out and the `*/15` automation tick.
        pattern: '20 1 * * *',
        tz: 'UTC',
        description: 'Fan out a cloud-posture collect per enabled AWS / Azure / GCP posture connection (Powerpipe benchmark → rolling Evidence). Daily because a run spawns an external Powerpipe process per connection; the evidence it writes carries a 30-day nextReviewDate.',
        defaultPayload: {},
    },
    {
        name: 'identity-sync-dispatch',
        pattern: '0 3 * * *',     // daily at 03:00 UTC
        description: 'Fan out an identity-sync per enabled Okta / Google Workspace / Entra ID / Active Directory connection (directory → ConnectedIdentityAccount)',
        defaultPayload: {},
    },
    {
        name: 'identity-joiner-dispatch',
        pattern: '30 4 * * *',    // daily at 04:30 UTC
        tz: 'UTC',
        // Each part of the time is load-bearing:
        //   - AFTER identity-sync-dispatch (03:00), because the pass reads link
        //     freshness and the account enumeration, both of which are only
        //     refreshed by a sync that returned PASSED. Before it, the pass
        //     would judge yesterday's evidence and refuse for the wrong reason.
        //   - BEFORE identity-leaver-dispatch (05:00), so the two halves of JML
        //     do not share a minute. They read the same tables and write to the
        //     same execution log, and an incident in one must not arrive inside
        //     the other's window and be triaged as part of it.
        //   - OFF the hour and off 04:00, which already carries retention-sweep.
        //
        // UTC, and the plan says so rather than this field pretending otherwise.
        // Owner decision 9 of 2026-09-19 fires the joiner on the tenant's own
        // timezone; nothing stores one, so every plan this job produces carries a
        // written caveat that a person whose local start date falls either side
        // of midnight UTC can be planned a day early or a day late.
        //
        // Declaration order in this array is NOT execution order — only the cron
        // pattern is.
        // NO SAFETY CLAIM IN THIS STRING, deliberately. "Writes nothing to any
        // directory" was true of the leaver's description too, until #2187 moved
        // a constant in another file and left this field answering the operator's
        // question wrongly for four days. What this job may do is the tenant's own
        // identityJoinerMode against the JOINER_MAX_MODE ceiling in source; both
        // are named here so a reader knows where to look, and neither is asserted.
        description: 'Fan out a joiner pass per (tenant, writable directory provider): assemble the starters the HR feed marks ONBOARDING, decide what identity each would be given, and record a decision per person with what the run could not check. How far a given tenant may go is that tenant\'s own identityJoinerMode, held under the JOINER_MAX_MODE ceiling in usecases/identity-joiner-pass.ts — read those two, not this field.',
        defaultPayload: {},
    },
    {
        name: 'identity-leaver-dispatch',
        pattern: '0 5 * * *',     // daily at 05:00 UTC
        // AFTER identity-sync-dispatch (03:00) on purpose: the pass acts only on
        // links a COMPLETE sync re-observed, so running it before the sync would
        // read yesterday's evidence and refuse for the wrong reason.
        // NOT clamped at DRY_RUN any more. This description asserted "writes
        // nothing to any directory" for the four days after #2187 raised
        // LEAVER_MAX_MODE to AUTOMATIC (2026-08-30), which is the shape of
        // safety claim that is worst to leave stale: an operator reading job
        // config to decide whether this job can act on a real directory got the
        // wrong answer from the field named `description`. What bounds the
        // blast radius is the per-tenant ladder, not a clamp.
        description: 'Fan out a leaver pass per (tenant, writable directory provider). What each pass may do is the tenant\'s own identityLeaverMode: DRY_RUN decides and records what a disable WOULD do; AUTOMATIC performs it. Tenants default to DISABLED.',
        defaultPayload: {},
    },
    {
        name: 'agent-owner-orphan-pass',
        pattern: '15 5 * * *',    // daily at 05:15 UTC
        // NO tenantId: absent means "discover the tenants holding an agent or a
        // non-DISABLED orphan-pass mode, and run each". See
        // `AgentOwnerOrphanPassPayload`. Each part of the time is load-bearing:
        //   - AFTER hris-sync-dispatch (04:00), because the HR signal reads
        //     `Employee.status`, which only the HRIS sync writes. Before it, a
        //     termination recorded yesterday would wait a further day.
        //   - AFTER identity-leaver-dispatch (05:00) and NOT in its minute. The
        //     issue fixes the order — a person's own accounts first, then the
        //     agents they owned — and the two must not share a minute for the
        //     reason the joiner and leaver do not: an incident in one must not
        //     arrive inside the other's window and be triaged as part of it.
        //     05:00 also carries compliance-snapshot and the onboarding sweep;
        //     05:30 carries compliance-posture-summary-dispatch.
        //   - BEFORE agent-kill-switch-drill (06:00). The drill engages and lifts
        //     only its canary, so the two cannot interfere, but a kill this pass
        //     engages is then in the incident report the drill's evidence sits
        //     beside — under its own metric, not the incident count.
        // Declaration order in this array is NOT execution order; only the cron
        // pattern is. NO SAFETY CLAIM in the description, for the joiner's
        // reason: what a tenant's pass may do is its own agentOrphanPassMode
        // under ORPHAN_PASS_MAX_MODE in src/lib/agentic/owner-orphan.ts.
        description: 'Per tenant, find the ACTIVE agents whose accountable owner has left (membership not ACTIVE, or the HR record matched by exact normalised email is TERMINATED) and record a decision per agent. What a given tenant\'s pass may do is that tenant\'s own agentOrphanPassMode, held under ORPHAN_PASS_MAX_MODE in src/lib/agentic/owner-orphan.ts — read those two, not this field.',
        defaultPayload: {},
    },
    {
        name: 'agent-credential-hygiene',
        pattern: '0 6 * * *',     // daily at 06:00 UTC
        // The time the issue states, and a SHARED minute on purpose. 06:00 also
        // carries agent-kill-switch-drill, risk-appetite-monitor, report-delivery
        // and daily-evidence-expiry. The drill's own entry fixes 06:00 to keep
        // its Finding OUT of the 03:00-05:00 identity chain's minutes, and this
        // pass is not part of that chain. Neither job reads what the other
        // writes: this one reads key and connection metadata and writes
        // OBSERVATION findings under its own sourceKind; the drill writes kill
        // and drill rows and a CRITICAL NONCONFORMITY only on FAILED. And it
        // writes no Evidence, so agentic-evidence-emission (06:30), which counts
        // the month's records, is unaffected by which finishes first.
        // AFTER the orphan pass (05:15), so a key bound to an agent the pass
        // just suspended is judged on the same morning's register.
        description: 'Per tenant, raise findings for weak agent credentials: live API keys unused for 30 days, with no expiry, older than the rotation age (the 90-day product default — no tenant setting exists), or bound to no registered agent; and external MCP server connections with an app-only grant and no named owner. Findings only — no credential is written. A finding closes only when a complete read shows its rule no longer fires.',
        defaultPayload: {},
    },
    {
        name: 'agent-signing-directory-check',
        pattern: '19 6 * * *',    // daily at 06:19 UTC
        // NO tenantId: absent means every live workspace with a directory
        // recorded. See `AgentSigningDirectoryCheckPayload`.
        //
        // The minute:
        //   - NOT on the hour. Every deployment runs this at the same moment, and
        //     what it reads is OTHER operators' servers, one of which may publish
        //     the keys of agents in many of them.
        //   - AFTER the orphan pass (05:15), so an agent retired or stopped that
        //     morning is read as it stands, and outside the 03:00-05:15 identity
        //     chain, so a finding here is not triaged as part of an incident there.
        //   - BEFORE notification-dispatch (07:00) and the 08:00 reminders.
        //   - 06:19 is a minute no other entry fires in, frequent ticks included.
        // Declaration order in this array is NOT execution order; only the cron
        // pattern is.
        description: 'Per tenant, read the signing key directory recorded for every agent that is not retired, at most once a day each and a few at a time, and record whether it is valid and which key ids it holds. An unusable directory on an agent holding spending authority is one finding per agent: at once when the directory answered and is wrong, after two failed days when nothing answered. It closes only on a valid read, or when a person withdraws the authority.',
        defaultPayload: {},
    },
    {
        name: 'agent-kill-switch-drill',
        pattern: '0 6 * * *',     // daily at 06:00 UTC
        // NO tenantId in the payload: absent means "discover the tenants that
        // run agents and drill each one". See `AgentKillSwitchDrillPayload`.
        //
        // The hour is not arbitrary and it is not sequencing, because nothing
        // here depends on another job — a warning worth keeping, since
        // declaration order in this array is NOT execution order and only the
        // cron pattern is. 06:00 UTC puts the drill AFTER the 03:00/05:00
        // identity chain rather than beside it, so a failing drill's CRITICAL
        // Finding does not arrive inside the same minute as an unrelated
        // directory incident and get triaged as part of it.
        description: 'Pull the agent kill switch for real, per tenant that runs agents, and check the MCP tool boundary refuses. AGENT scope end-to-end against a committed kill on a canary target; TENANT and PLATFORM scopes at the predicate level inside a rolled-back transaction. Records an AgentKillSwitchDrill row + Evidence every run, and raises a CRITICAL Finding on FAILED.',
        defaultPayload: {},
    },
    {
        name: 'agentic-evidence-emission',
        pattern: '30 6 * * *',    // daily at 06:30 UTC
        // NO tenantId and NO asOf: absent means "every tenant holding a live
        // agentic control, for the month containing this tick". See
        // `AgenticEvidenceEmissionPayload`.
        //
        // The half-hour after the kill-switch drill (06:00) and not beside it,
        // because the drill WRITES an Evidence row per tenant and this pass reads
        // the month's records to count them. Running them in the same minute
        // would make whether today's drill is inside today's artefact depend on
        // which finished first — a difference nobody could explain from the
        // artefact. Declaration order in this array is NOT execution order; only
        // the cron pattern is.
        description: 'Emit the month\'s agent-action-receipt, AI-decision-record, agent-harness-scan, agent-probe-run and per-agent spending-authority evidence onto the controls that discharge those obligations (a harness, probe or spending-authority month that is incomplete is emitted as NEEDS_REVIEW, never as complete), and withdraw artefacts whose control has been removed. Idempotent on (tenant, control, kind, period): a daily tick inside one month rewrites the same rows rather than adding new ones.',
        defaultPayload: {},
    },
    {
        name: 'agent-harness-estate-staleness',
        pattern: '47 6 * * *',    // daily at 06:47 UTC
        // NO tenantId: absent means "discover the tenants using the harness
        // (an estate, a scanner key, or a stale-estate finding still open) and
        // run each". See `AgentHarnessEstateStalenessPayload`.
        //
        // The time, and each part of it is load-bearing:
        //   - DAILY, and late in the UTC morning, because scanners run on their
        //     own anchors (`schedule.everyHours` from each run's start), so no
        //     minute is after every scanner. The health rule already tolerates
        //     half a cadence of lateness, so the minute moves when a stale
        //     estate is reported by at most a day and never whether it is; a
        //     slot after the overnight window an operator would anchor a nightly
        //     scan in gives last night's report the chance to arrive first.
        //   - AFTER agentic-evidence-emission (06:30), which also reads the
        //     harness scans. Neither writes what the other reads — this pass
        //     writes Findings and an execution row, the emission writes Evidence
        //     — but an incident in one must not arrive inside the other's minute
        //     and be triaged as part of it.
        //   - NOT at 06:00 beside agent-credential-hygiene and the kill-switch
        //     drill, which raise agentic Findings of their own, for that reason.
        //   - BEFORE notification-dispatch (07:00) and the 08:00 reminders.
        //   - 06:47 is a minute no other entry fires in: not the hourly :00 or
        //     the reaper's :37, and not a multiple of 2, 5, 10 or 15, so none of
        //     the frequent ticks either.
        // Declaration order in this array is NOT execution order; only the cron
        // pattern is.
        description: 'Per tenant, judge every client harness estate against its cadence with the rule the health card runs (lib/agentic/harness-estate-health.ts), open one finding per stale estate naming the estate, its scanner and the sources missing or incomplete, and record the pass, including a tenant with no estate as evaluated 0. A finding closes only when a complete scan of the estate arrives — never on an edit or a removal of the estate.',
        defaultPayload: {},
    },
    {
        name: 'agent-fingerprint',
        pattern: '53 1 * * *',    // daily at 01:53 UTC
        // NO tenantId: absent means "the tenants the operator named in
        // AGENT_BEHAVIOUR_DETECTOR_TENANTS". With the operator's switch off —
        // the default — the tick reads nothing and counts one `disabled`.
        //
        // The time, and each part of it is load-bearing:
        //   - AFTER 00:00 UTC, because the job scores the UTC day that just
        //     CLOSED (`previousUtcDay`), and nearly two hours after it so the
        //     ledger has settled: a run started before midnight writes its last
        //     decision-log rows and behaviour windows after it, and a scored day
        //     is never re-scored (idempotent on tenant, agent, day).
        //   - BEFORE the identity chain (03:00-05:15) and the 06:00 agentic
        //     passes, which raise Findings of their own: an incident in one must
        //     not arrive inside another's minute and be triaged as part of it.
        //     The owner-orphan pass and the kill-switch drill write kill rows;
        //     this pass may LATCH a breaker, and the two stops should not share
        //     a window.
        //   - NOT at 01:00 or 01:20 or 02:00, which carry other entries, and
        //     01:53 is a minute no other entry fires in: not the hourly :00 or
        //     the reaper's :37, and not a multiple of 2, 5, 10 or 15.
        // Declaration order in this array is NOT execution order; only the cron
        // pattern is. NO SAFETY CLAIM in the description: whether a tenant is
        // judged, and whether it may latch, is the operator's three keys in
        // src/lib/agentic/behaviour-detector-switch.ts — read that, not this.
        description: 'For each tenant the operator named, score every registered agent\'s previous UTC day against its own rolling baseline of active days (counts only — never content), record the day, raise one finding per anomalous agent, and at the higher threshold latch the agent\'s existing circuit breaker when the operator\'s latch key is on. Idempotent on (tenant, agent, day).',
        defaultPayload: {},
    },
    {
        name: 'integration-passport-sweep',
        pattern: '45 5 * * 0',    // weekly, Sunday 05:45 UTC
        // NO tenantId and NO asOf: absent means "every tenant with an external
        // agent connection or a recent passport, for the ISO week containing
        // this tick". See `IntegrationPassportSweepPayload`.
        //
        // The slot, checked against every other entry here:
        //   • No other named job fires on Sunday or at 05:45. At :45 only the
        //     every-5-minute ticks (sla-monitor, dau-mau-aggregator,
        //     audit-outbox-flush, control-test-scheduler) and the every-15
        //     automation-runner fire, and none reads or writes a passport's
        //     tables.
        //   • AFTER identity sync (03:00), HRIS (04:00), the joiner and leaver
        //     passes (04:30, 05:00) and compliance-posture (05:30), so an
        //     incident in one does not arrive inside another's minute.
        //   • 45 minutes BEFORE the daily 06:30 agentic-evidence-emission, whose
        //     withdrawal sweep judges every CURRENT artefact, passports included:
        //     this week's passport exists before that morning's withdrawal pass
        //     and is judged by it, rather than racing it.
        //   • Not at 06:00 beside the kill-switch drill, which also writes
        //     Evidence and Findings.
        //   • SUNDAY because the ISO week ends on Sunday, so the run lands on the
        //     last day of the week it evidences; off the hour, like 04:30.
        // Declaration order in this array is NOT execution order; only the cron
        // pattern is.
        description: 'Build every external agent connection\'s integration passport from stored rows, compare it with the last one emitted, raise a Finding for each change the passport specification defines as drift (owned by the connection\'s accountable owner, or the tenant\'s OWNER role when it has none), and emit the week\'s passports as Evidence on the supplier and access controls. Idempotent per ISO week.',
        defaultPayload: {},
    },
    {
        name: 'calendar-push-dispatch',
        pattern: '0 3 * * *',     // daily at 03:00 UTC
        // NO `tz`. The bucket guard's parser reads only `pattern` and ignores
        // tz, while dispatchJobId floors on UTC boundaries — so a zoned cron
        // puts two firings 23h apart on the DST spring-forward day, which can
        // land in one UTC bucket and silently skip a run.
        description: 'Fan out a per-tenant calendar push per tenant with a live user calendar connection',
        defaultPayload: {},
    },
    {
        name: 'hris-sync-dispatch',
        pattern: '0 4 * * *',     // daily at 04:00 UTC
        description: 'Fan out an hris-sync per enabled HRIS connection — BambooHR, Workday (roster → Employee)',
        defaultPayload: {},
    },
    {
        name: 'risk-appetite-monitor',
        pattern: '0 6 * * *',     // daily at 06:00 UTC
        description: 'Scan every tenant portfolio for risk-appetite threshold breaches (RQ-2)',
        defaultPayload: {},
    },
    {
        name: 'risk-snapshot',
        pattern: '0 2 * * *',     // daily at 02:00 UTC
        description: 'Capture daily per-risk + portfolio snapshots for trend/velocity analytics (RQ-9)',
        defaultPayload: {},
    },
    {
        name: 'dau-mau-aggregator',
        pattern: '*/5 * * * *',   // every 5 minutes
        description: 'Refresh the DAU/MAU active-user snapshot the business.tenant.active gauges report',
        defaultPayload: {},
    },
    {
        name: 'onboarding-abandonment-sweep',
        pattern: '0 5 * * *',     // daily at 05:00 UTC
        description: 'Emit business.onboarding.abandoned for tenants idle ≥7 days on an onboarding step',
        defaultPayload: {},
    },
    {
        name: 'report-delivery',
        pattern: '0 6 * * *',     // daily at 06:00 UTC
        description: 'Generate + deliver due scheduled risk reports (RQ-10)',
        defaultPayload: {},
    },
    {
        name: 'schedule-trigger-sweep',
        pattern: '0 7 * * *',     // daily at 07:00 UTC
        description: 'Fire SCHEDULE automation rules whose target entity is N days from its due date',
        defaultPayload: {},
    },
    {
        name: 'daily-evidence-expiry',
        pattern: '0 6 * * *',     // daily at 06:00 UTC
        description: 'Sweep expiring evidence at 30/7/1 day thresholds + flush outbox',
        defaultPayload: {},
    },
    {
        name: 'audit-outbox-flush',
        pattern: '*/5 * * * *',   // every 5 minutes
        // #2657 — the audit trail's own drain, and why it exists at all.
        //
        // An AUTHZ_DENIED write that cannot reach the hash chain now goes to
        // `AuditOutbox` instead of being swallowed, so the record is durable
        // before the response. That makes the entry SAFE; it does not yet make
        // it EVIDENCE. Without this schedule the outbox is a table that only
        // grows and the denial still never appears in the trail — the original
        // defect, moved one table over.
        //
        // FIVE minutes rather than the notification drain's ten. The failure
        // being backed up is per-tenant advisory-lock contention (#2653),
        // which clears in seconds, so the queue should be short-lived. And the
        // cost profile is different: a pass is one indexed query when empty,
        // and each non-empty row is a local database append rather than an
        // SMTP round trip to a third party, so a shorter cadence does not risk
        // the retry storm that argument was about.
        //
        // Not one minute: a security entry arriving up to five minutes after
        // the denial is a bound an operator can state plainly, and polling the
        // table twelve times an hour for a queue that is empty almost always
        // is the right trade against a worker slot.
        description: 'Replay queued audit entries onto the hash chain (#2657)',
        defaultPayload: {},
    },
    {
        name: 'notification-outbox-flush',
        pattern: '*/10 * * * *',  // every 10 minutes
        // THE OUTBOX'S OWN CADENCE, and the reason it needs one.
        //
        // `daily-evidence-expiry` above also flushes the outbox, and for a long
        // time that was the ONLY scheduled drain. Every notification in the
        // product — a digest, a task reminder, the mail that tells a manager a
        // leaver's directory account was disabled — therefore left the building
        // at 06:00 UTC or not that day at all. The leaver pass runs at 05:00,
        // so its mail waited an hour on a good day; and because the flush sat
        // behind three unguarded awaits, a throw in any evidence sweep pushed
        // it to the NEXT 06:00 tick, ~25 hours later. The delivery latency of a
        // directory write was a function of an unrelated job's health.
        //
        // Ten minutes rather than five or one: the drain is one indexed query
        // per tick when the queue is empty, but each non-empty pass holds a
        // worker slot for an SMTP round trip per row, and nothing in this
        // product is urgent at one-minute granularity. Ten bounds the worst
        // case an operator has to explain ("the mail is at most ten minutes
        // behind the event") without turning the worker into a poller.
        //
        // Running BESIDE the 06:00 flush rather than replacing it, deliberately:
        // draining twice in one minute is free (each row is claimed atomically
        // before its send, so the loser of a race sends nothing), and leaving
        // the expiry job's own tail in place means the three sweeps still hand
        // their freshly-enqueued mail straight to a flush instead of waiting up
        // to ten minutes for this one.
        description: 'Drain PENDING notification emails to the configured provider. The outbox has no other short-cadence flush: without this, delivery waits for the 06:00 evidence-expiry job. Idempotent — each row is claimed before it is sent, so overlapping passes cannot double-send.',
        // Empty: no tenantId means drain every tenant's queue, which is what a
        // platform-level job must do. A tenant-scoped drain is the admin button
        // on the notification-settings page, which passes its own tenantId.
        defaultPayload: {},
    },
    {
        name: 'data-lifecycle',
        pattern: '0 3 * * *',     // daily at 03:00 UTC
        description: 'Purge soft-deleted records, expired evidence, JML identity artefacts and legacy access snapshots past their retention; then run the per-row retention sweep, and enqueue again every workspace key rotation whose previous key may now be retired. The legacy-snapshot windows are the tenant settings legacySnapshotRetentionDays and legacySnapshotUnconsumedRetentionDays, never constants in this field — see scheduled-job-description-claims for why a description must not state a per-tenant value.',
        defaultPayload: { dryRun: false },
    },
    {
        name: 'audit-pack-snapshot-encryption',
        pattern: '23 2 * * *',    // daily at 02:23 UTC
        // NO tenantId: absent means "find every tenant holding a plaintext
        // snapshot and run each". See `AuditPackSnapshotEncryptionPayload`.
        //
        // DAILY rather than once (owner decision, 2026-11-19, #5455): the
        // backfill needs no operator step, and anything a bypass path writes in
        // plaintext later is closed the next night. Once no plaintext row is
        // left a run is two counts over the table.
        //
        // The minute:
        //   - in the quiet early-UTC window, away from daytime pack exports;
        //   - BEFORE data-lifecycle (03:00), which can purge a tenant and its
        //     rows, so the two never touch one tenant's rows in the same minute;
        //   - 02:23 is a minute no other entry fires in: not the hourly :00, the
        //     reaper's :37, nor a multiple of 2, 5, 10 or 15, so none of the
        //     frequent ticks either.
        // Declaration order in this array is NOT execution order; only the cron
        // pattern is.
        description: 'Encrypt audit-pack item snapshots still stored in plaintext (written before the column was encrypted) under each tenant\'s own key, skipping a tenant whose key rotation is in flight; report the column before and after (plaintext, encrypted, empty, total) so a run that found nothing is distinguishable from one that read nothing.',
        defaultPayload: {},
    },
    {
        name: 'vendor-monitoring',
        pattern: '0 2 * * *',     // daily at 02:00 UTC (after NVD sync, before the morning digest)
        description:
            'Continuous vendor posture sweep — re-check breach feeds, SOC 2 / cert attestation expiry, and public TLS grade for every enabled monitor; flip stale assessments into reassessment-due, record the posture timeline, and (opt-in) materialise vendor findings + notify owners. No-op when VENDOR_MONITOR_ENABLED=0.',
        defaultPayload: {},
    },
    {
        name: 'nvd-cve-sync',
        pattern: '0 1 * * *',     // daily at 01:00 UTC (before the morning monitors)
        description: 'Ingest recent CVEs from the NIST NVD 2.0 API into the global catalog, then match against tenant asset CPE data. No-op when NVD_SYNC_ENABLED=0.',
        defaultPayload: {},
    },
    {
        name: 'policy-review-reminder',
        pattern: '0 8 * * *',     // daily at 08:00 UTC
        description: 'Find overdue policies and emit audit events / notifications',
        defaultPayload: {},
    },
    {
        name: 'task-due-notification',
        // Daily at 08:00 in the configured local zone (NOTIFICATIONS_TZ,
        // default Europe/Sofia) — the start of the working day, and
        // the same zone the windows are classified in so a task due
        // near local midnight is bucketed by the local calendar day.
        // Creates one in-app TASK_DUE notification per task at each of
        // three reminder windows: one week before, one day before, and
        // on the day the task's `dueAt` falls. Idempotent by local-tz
        // day — re-running is safe (dedupeKey unique index absorbs
        // repeats).
        pattern: '0 8 * * *',
        tz: env.NOTIFICATIONS_TZ,
        description:
            'Create in-app TASK_DUE notifications for tasks one week before, one day before, and on their due date.',
        defaultPayload: {},
    },
    {
        name: 'company-papers-sweep',
        // Daily at 08:15 in NOTIFICATIONS_TZ, after the task and evidence
        // request scans of the same morning. Every bell is keyed on the paper,
        // its due day and the step it has reached, so a repeat writes nothing
        // and a missed day is made up by the next.
        pattern: '15 8 * * *',
        tz: env.NOTIFICATIONS_TZ,
        description:
            'Ring for company papers past their day (the day after, a week after, then every 30 days) and give a paper nobody looks after to the workspace\'s longest-standing owner.',
        defaultPayload: {},
    },
    {
        name: 'evidence-request-due-notification',
        // Daily at 08:05 in NOTIFICATIONS_TZ: the task scan's working-day
        // start and zone, five minutes later so the two scans do not share
        // a tick. Rings the bell for open or returned evidence requests due
        // in one week, tomorrow or today, for both sides (#6040). Idempotent
        // by local-tz day (the dedupeKey unique index absorbs repeats).
        pattern: '5 8 * * *',
        tz: env.NOTIFICATIONS_TZ,
        description:
            'Create in-app evidence request reminders for open or returned requests one week before, one day before, and on their due date.',
        defaultPayload: {},
    },
    {
        name: 'evidence-request-release',
        // Hourly from 08:00 to 20:00 in NOTIFICATIONS_TZ (Infleqt Audit 4Uj,
        // #6453; owner decision 137): the first run of a day opens the drafts
        // whose release date it is, at the hour the due reminders run; the
        // later runs only catch a release a deploy or a restart held back. At
        // minute 2, off the 08:00 and 08:05 reminder ticks.
        pattern: '2 8-20 * * *',
        tz: env.NOTIFICATIONS_TZ,
        description:
            'Open the draft evidence requests whose release date is today, each as the person who scheduled it.',
        defaultPayload: {},
    },
    {
        name: 'client-request-digest',
        // Mondays at 08:10 in NOTIFICATIONS_TZ (Infleqt Audit 3e part 2,
        // #6240; owner decision 75): the start of the working week, five
        // minutes after the evidence request reminders so the two do not
        // share a tick. Emails each client user the requests still waiting
        // for them, only when there are any. Idempotent by local-tz day.
        pattern: '10 8 * * 1',
        tz: env.NOTIFICATIONS_TZ,
        description:
            'Email each client user, every Monday, the evidence requests still waiting for them; nothing when none are.',
        defaultPayload: {},
    },
    {
        name: 'access-review-reminder',
        // Daily at 04:00 UTC — chosen so reminders land at the start
        // of the European workday and a few hours before
        // policy-review-reminder so the dedupe outbox isn't competing
        // for the per-tenant rate-limit token bucket. Idempotent
        // by-day, so re-running this is safe.
        pattern: '0 4 * * *',
        description:
            'Nudge access-review reviewers when their campaign deadline is approaching and decisions are still pending.',
        defaultPayload: {},
    },
    {
        name: 'access-review-overdue-escalation',
        // Daily at 04:15 UTC — sits between G-4's 04:00 reviewer
        // reminder and the 04:30 exception monitor. Each campaign
        // already got its reviewer-targeted nudge fifteen minutes
        // earlier; this job adds the admin-fan-out for the subset
        // that's past the grace tail. Idempotent by-day via the
        // outbox dedupe key. (Audit Coherence S7, 2026-05-24)
        pattern: '15 4 * * *',
        description:
            'Escalate severely overdue access-review campaigns to tenant ADMIN/OWNERs so they can change the reviewer or due date, decide the pending rows, or chase.',
        defaultPayload: {},
    },
    {
        name: 'exception-expiry-monitor',
        // Daily at 04:30 UTC — chosen to land between the 04:00
        // access-review reminder (G-4) and the 05:00 compliance-
        // snapshot, with idle DB capacity. Calendar-day-based
        // trigger means time-of-day drift doesn't move the window.
        pattern: '30 4 * * *',
        description:
            'Flag control exceptions approaching their `expiresAt` deadline at 30 / 14 / 7 day windows + emit reminder notifications.',
        defaultPayload: {},
    },
    {
        name: 'retention-sweep',
        pattern: '0 4 * * *',     // daily at 04:00 UTC
        description: 'Archive evidence with elapsed retention periods',
        defaultPayload: {},
    },
    {
        name: 'evidence-stale-review-sweep',
        pattern: '30 6 * * *',    // daily at 06:30 UTC (before notification-dispatch at 07:00)
        description: 'Transition APPROVED evidence past its nextReviewDate to NEEDS_REVIEW, so the 07:00 dispatch tells the owner the same morning',
        // Empty: no tenantId means sweep every tenant in one updateMany.
        defaultPayload: {},
    },
    {
        name: 'notification-dispatch',
        pattern: '0 7 * * *',     // daily at 07:00 UTC (single-pass: runs monitors internally)
        description: 'Single-pass pipeline: run all monitors → group by owner → dispatch digest notifications. Replaces separate monitor+dispatch schedule to prevent duplicate DB scans.',
        defaultPayload: {},
    },
    {
        name: 'compliance-snapshot',
        pattern: '0 5 * * *',     // daily at 05:00 UTC (before dashboard traffic)
        description: 'Generate daily ComplianceSnapshot for trend reporting. Idempotent — safe to re-run.',
        defaultPayload: {},
    },
    {
        name: 'compliance-posture-summary-dispatch',
        pattern: '30 5 * * *',    // daily at 05:30 UTC (after the compliance snapshot, before dashboard traffic)
        description: 'Fan out the AI compliance-posture summary per active tenant (dashboard hero). Idempotent — upserts one cached row per tenant.',
        defaultPayload: {},
    },
    {
        name: 'compliance-digest',
        pattern: '0 8 * * 1',     // weekly Monday at 08:00 UTC
        description: 'Send weekly compliance digest email to tenant admins. Reuses snapshot data — no live aggregation.',
        defaultPayload: {},
    },
    {
        name: 'control-test-scheduler',
        pattern: '*/5 * * * *',   // every 5 minutes
        description:
            'Epic G-2 — scan ACTIVE ControlTestPlan rows whose nextRunAt is due (or NULL, for bootstrap) — regardless of automationType — and enqueue per-plan control-test-runner jobs.',
        defaultPayload: {},
    },
    {
        name: 'external-write-dispatch',
        // Every ten minutes. A human has approved this write and is entitled to
        // see it land; an hourly pass would make "approved" mean "some time
        // today". Ten rather than five keeps it off the `control-test-scheduler`
        // tick, and the pass costs one `groupBy` when nothing is pending, which
        // is almost always.
        pattern: '*/10 * * * *',
        description:
            '#2861 — send the external writes a human approved. Sweeps ExternalWriteJournal rows left PENDING by approveAgentProposal: re-checks the connection rung, re-runs the paired prior-state read, refuses on drift, then dispatches. Every refusal settles the row FAILED with its reason and sends nothing; a send that throws settles INDETERMINATE rather than FAILED, because nobody can claim the far end was unchanged. A missed run delays approved writes and cannot send an unapproved one.',
        defaultPayload: {},
    },
    {
        name: 'agent-proposal-expiry',
        // 00:40 UTC daily. Off the hour and ahead of the 01:00 NVD sync, so it
        // does not share a tick with anything; the work is two statements plus
        // a bounded loop of audit appends, and the audit chain serialises on an
        // advisory lock that other jobs also want.
        //
        // NO ORDERING RELATIONSHIP with `agent-proposal-sample-audit`, and that
        // is worth stating because CLAUDE.md warns that declaration order here
        // is not execution order. The two act on DISJOINT populations — this
        // one on PENDING proposals, the sampler on already-approved ones — so
        // neither reads what the other writes and they can run in either order.
        pattern: '40 0 * * *',
        description:
            'OWASP ASI09 — close the review window on stale agent proposals. Moves PENDING proposals past their expiresAt to the terminal EXPIRED status and stamps a deadline onto rows written before the column existed. Deletes nothing: an expired proposal is the record of something an agent asked for and no human agreed to. Bookkeeping only — approveAgentProposal refuses a closed window by reading the clock, so a missed run cannot let a stale proposal be approved. The same pass pauses, in one workspace, a skill of a module of which people there refused more than half (module-skill-brake); a missed run pauses it a day later.',
        defaultPayload: {},
    },
    {
        name: 'agent-proposal-sample-audit',
        // WEEKLY, Monday 09:30 UTC, and the cadence is the calibration rather
        // than an arbitrary slot. A candidate is any approved proposal in the
        // last 30 days that has NOT already been sampled, so a DAILY draw of
        // ~10% of the remainder converges on re-reviewing nearly every
        // approval within the month — which turns a sample into a second full
        // review queue, i.e. reinvents the depth problem this whole subsystem
        // exists to bound. Weekly keeps the retrospective review a sample.
        //
        // Monday morning because the output is a human queue, not a machine
        // one: it wants to land at the start of a working week rather than in
        // the small hours beside the other sweeps.
        pattern: '30 9 * * 1',
        description:
            'OWASP ASI09 — draw a keyed random sample of already-APPROVED agent proposals and open a retrospective review on each, so the disagreement rate is measurable. Every other signal describes the SHAPE of the review behaviour; this one is the only measure of whether approvals were RIGHT. The draw is HMAC-keyed per tenant and rank-based over a population that includes later approvals, so it is reproducible from (seed, epoch, candidates) and unpredictable to a reviewer at approval time. Idempotent by the (tenantId, proposalId) unique index.',
        defaultPayload: {},
    },
    {
        name: 'audit-workpaper-sample-review',
        // DAILY at 09:40 UTC (owner decision, 2026-10-19). Every day, so an item
        // recorded UNASSIGNED — drawn before anybody was declared third-line, or
        // whose only third-line member owns the auditor — is assigned within a
        // day of somebody becoming eligible, rather than waiting for a monthly
        // run; and so a reviewer who left internal audit is replaced within a day.
        //
        // Daily does NOT enlarge the sample. Whether a workpaper is drawn is a
        // fixed function of its own keyed score, the rate and the epoch its
        // period fixes, so deciding it again gives the same answer; and the
        // (tenantId, workpaperId) unique index holds one row per workpaper, so
        // a drawn one is never drawn twice. A day with no new workpaper and no
        // rate change draws nothing, and a second run on the same day changes
        // nothing (a valid assignment is never moved, an unchanged UNASSIGNED
        // reason is not rewritten). That is the difference from the ASI09
        // sampler, whose draw is a rank over a population and would creep if
        // re-run.
        //
        // After the auditor agent's runs: the pilot's procedure plans run at
        // 06:17 UTC on the 2nd (`usecases/audit-pilot-setup.ts`, `CRON`), so the
        // same day's sweep draws them three hours later, and a run the
        // control-test runner retried, or a re-run the second line started by
        // hand, is drawn the next morning.
        //
        // 09:40: working hours, when internal audit reads the queue, and off the
        // busy minutes — nothing else runs at :40 in this hour, and the ASI09
        // sampler's Monday 09:30 is ten minutes clear.
        pattern: '40 9 * * *',     // daily at 09:40 UTC
        description:
            "#3677 — internal audit's sampling of the auditor agent's workpapers, daily. Draws each workpaper not yet drawn by its HMAC-keyed score against the tenant's rate (TenantSecuritySettings.workpaperReviewSamplePercent, 100% in the pilot), with the epoch fixed by the workpaper's period, and assigns it by a keyed draw from the same epoch to an ACTIVE third-line member who does not own the auditor agent — or records it UNASSIGNED with a named reason. Re-draws, every day, only a PENDING row nobody can answer (an UNASSIGNED one, or one whose reviewer is no longer eligible), and raises any dissent finding proposal a failed answer left unraised. Idempotent by the (tenantId, workpaperId) unique index and the per-review proposal origin.",
        defaultPayload: {},
    },
    {
        name: 'audit-narrative-dispatch',
        // DAILY at 08:50 UTC (#3749, owner decision 4: "a job starts one run
        // after each period's procedures have run"). The procedure plans run at
        // 06:17 UTC on the 2nd; a workpaper waits NARRATIVE_SETTLE_HOURS (24)
        // before it is narrated, so the period's other procedures have run too,
        // and the first dispatch for a month is the 3rd. Daily because a period
        // with more workpapers than one answer carries is narrated over several
        // days, each run skipping what is narrated, and because a refused tenant
        // (an unscored auditor, a missing grant) should be picked up the day it
        // is fixed.
        //
        // 08:50: before internal audit's 09:40 sampling sweep and its working
        // hours, so a narrative is on the review sheet when the queue is read;
        // and off the 08:00 jobs and the busy minutes.
        pattern: '50 8 * * *',     // daily at 08:50 UTC
        description:
            "#3749 — start the auditor agent's narrative of a period's workpapers, at most once a day per tenant. Picks the period of the tenant's oldest workpaper that has no narrative, whose period has ended and which is at least 24 hours old, and starts one audit-narrative run for it as the auditor agent that wrote it, with that agent's owner's permissions. Refuses by name: a tenant that ran one in the last 20 hours, whose runs resolve to the static engine, whose auditor is missing, inactive, unscored, not granted list_audit_workpapers, killed or breaker-latched, or whose owner cannot read workpapers. The run's narratives are stored by the capture when it settles; this job writes nothing itself.",
        defaultPayload: {},
    },
    {
        name: 'audit-dataset-sweep',
        pattern: '*/10 * * * *',     // a lost import should not wait for a person to notice
        description:
            'Infleqt Audit 6b: ask again for client-data imports that are waiting or running with nobody at work on them and have been silent for five minutes past their time, and for the summaries of imported data that were not made or failed fewer than three times; and clear the lines, refused lines and summaries that ended or deleted imports left behind, and the lines a person removed from a completed audit. It counts nothing against an import and ends none.',
        defaultPayload: {},
    },
    {
        name: 'incident-notification-deadlines',
        pattern: '0 * * * *',     // hourly — a 24h Article 23 deadline needs sub-day granularity
        description:
            'NIS2 Article 23 deadline clock — flip incident notification deadlines PENDING→DUE→OVERDUE and fire owner + admin alerts. Runs hourly because a 24h early-warning deadline needs sub-day granularity.',
        defaultPayload: {},
    },
];


/**
 * Job names this app once scheduled and no longer does.
 *
 * Removing an entry from {@link SCHEDULED_JOBS} does NOT remove its scheduler
 * from Redis — the scheduler outlives the code and keeps firing on its old
 * cadence, and `scripts/worker.ts` logs "no executor registered for job —
 * skipping" on every tick. Listing the name here is what authorises
 * `registerSchedules` to delete that scheduler on its next run (see
 * `register-schedules.ts`). The list is an ALLOWLIST, not a record: a name
 * absent from it is never deleted, so forgetting to add one costs you the log
 * noise, while adding the wrong one deletes a live schedule. The guard in
 * `tests/guards/scheduler-orphan-reconciliation.test.ts` refuses any name that
 * is also in SCHEDULED_JOBS for exactly that reason.
 *
 * These names are deliberately plain strings, not `JobName`. The whole point is
 * to name jobs that no longer exist in `JobPayloadMap` — typing this as
 * `JobName` would make it impossible to retire a job in the same change that
 * deletes its type.
 *
 * Entries may be dropped once every deployment has registered at least once
 * since the retirement, because by then no scheduler with that name survives
 * anywhere. Keep a dated note when you add one so a later reader can tell.
 *
 * Empty today, and that is the honest state — no scheduled job has been removed
 * since the reconciliation path was added. The first removal fills it in.
 */
export const RETIRED_SCHEDULED_JOB_NAMES: readonly string[] = [];
