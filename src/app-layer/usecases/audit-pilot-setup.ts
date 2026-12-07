/**
 * SET UP THE PILOT AUDITOR AND ITS FIVE PROCEDURE PLANS, as the owner
 * (#3676, step 3c; owner decision 8, 2026-10-19; reachable in the product
 * since #3807).
 *
 * Step 3c's exit is "the auditor agent re-performs all five procedures for the
 * pilot period and writes a workpaper for each". That needs, in the pilot
 * tenant: a registered auditor agent owned by a second-line member, holding
 * `propose_finding` and nothing outside the auditor's remit, ACTIVE; and one
 * scheduled control-test plan per library v1 procedure, carrying the pilot's
 * parameters. This usecase is how that state is reached, and how it is
 * checked. Two callers reach it: the `/agents/audit-pilot` page, through
 * `POST /admin/agents/audit-pilot`, as the signed-in owner; and
 * `scripts/audit-pilot-setup.ts`, which resolves the owner's membership from an
 * e-mail and calls it with that context.
 *
 * ## What it writes, and how
 *
 * Nothing directly. Every write is a call to the usecase a person would reach
 * through the product — `registerAgent`, `grantAgentTool`,
 * `activateRegisteredAgent`, `createTestPlan`, `scheduleTestPlan` — under the
 * OWNER'S OWN context, so each write meets the same refusals, lands the same
 * audit row and is attributed to the person whose decision it is. The owner is
 * the caller: an audit procedure's plan is set only by a person who owns the
 * auditor (`AUDIT_PROCEDURE_PLAN_OWNER_ONLY`), so an API key, an agent and a
 * job are refused here (`OWNER_NOT_A_PERSON`) before anything is read.
 *
 *   1. Register the auditor (`isAuditor`, autonomy 2, `WRITE_TENANT_DATA`,
 *      reversible, first party), owned by the caller — or by the member
 *      `ownerUserId` names (#6173), which is what makes this reachable in a
 *      workspace with ONE owner: the auditor's owner must be second line, and
 *      nobody may declare their own line, so the caller cannot be both.
 *   2. Grant `propose_finding`. No read tool: the five procedures read their
 *      populations through the handler and call none, so the remit's read
 *      tools would be authority the job does not use.
 *   3. Activate it, from DRAFT only, if activation allows. Registration does
 *      not score an agent and activation refuses an unscored one, so on a
 *      fresh tenant this step reports PENDING `UNSCORED`: the owner completes
 *      the agent's risk assessment in the product (this never answers it),
 *      then runs it again. A SUSPENDED auditor is left suspended.
 *   4. One plan per procedure, INTEGRATION, on the control it audits, with the
 *      pilot's parameters — `leaverWindowHours` 24 and `remediationWindowDays`
 *      14, agreed 2026-10-19 for the pilot (decision 7). The values live HERE
 *      and on each plan; the library has no default and must not grow one.
 *      Monthly procedures run at 06:17 UTC on the 2nd, quarterly ones on the
 *      2nd of Jan/Apr/Jul/Oct, each auditing the period that has just ended:
 *      after the identity chain's 03:00-05:00 jobs and past procedure 3's
 *      24-hour settle margin.
 *
 * ## Which control each plan is on
 *
 * Mapped from the catalogue's identifiers when the mapping is clean: the
 * procedure's ISO/IEC 27001:2022 identifiers, in catalogue order, matched
 * against each live control's `annexId` and `code` (as `A.5.16` or the
 * template spelling `A-5.16`). The first identifier that matches anything
 * decides: exactly one control and the plan goes there; more than one and the
 * mapping is refused `CONTROL_AMBIGUOUS`. No match for any identifier is
 * `CONTROL_MISSING`. `controls` names the control per procedure instead, and
 * an id that is not a live control of the tenant is `CONTROL_MISSING` too. A
 * plan that already exists keeps its control.
 *
 * ## Contract
 *
 *   - DRY RUN BY DEFAULT. Reports what it would do and writes nothing; `apply`
 *     writes.
 *   - Every named refusal is decided BEFORE the first write, in both modes,
 *     and writes nothing. A usecase may still refuse at apply for a reason of
 *     its own; that throws, and every step before it is one a re-run
 *     recognises.
 *   - IDEMPOTENT. The auditor is found by name, the grant by tool, each plan
 *     by its procedure and auditor (or, for a plan a crash left created but
 *     not scheduled, by its name on its control). A step whose state is
 *     already reached is UNCHANGED, and a re-run on a set-up tenant writes
 *     nothing, not even an audit row. A plan whose schedule or parameters
 *     differ from the pilot's is REPORTED, never overwritten: that is the
 *     second line's later decision, not drift for this to undo.
 */
import { isDeepStrictEqual } from 'node:util';

import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { meetsAgentGovernanceWrite } from '@/app-layer/policies/agent-governance.policies';
import { evaluateOwnerIndependenceInTx } from '@/app-layer/usecases/auditor-independence';
import { registerAgent, activateRegisteredAgent } from '@/app-layer/usecases/agent-registry';
import { grantAgentTool } from '@/app-layer/usecases/agent-tool-exposure';
import { createTestPlan } from '@/app-layer/usecases/control';
import { scheduleTestPlan } from '@/app-layer/usecases/test-scheduling';
import {
    AUDIT_PROCEDURE_LIBRARY_V1,
    AUDITOR_PROPOSE_TOOL,
    LIBRARY_V1_PROCEDURE_IDS,
    LIBRARY_V1_STATUS_SENTENCE,
    isLibraryV1Procedure,
    type LibraryV1ProcedureId,
} from '@/lib/agentic/audit-procedure-library';
import { PROCEDURE_PLAN_PREFIX } from '@/lib/agentic/agentic-check-titles';

export const DEFAULT_AUDITOR_NAME = 'Pilot auditor (library v1)';

/** The pilot's parameters, agreed 2026-10-19 (decision 7). Entered on each plan; never a library default. */
export const PILOT_PARAMETERS: Readonly<Record<LibraryV1ProcedureId, Readonly<Record<string, number>>>> = {
    'iam.leaver_timeliness': { leaverWindowHours: 24 },
    'iam.recertification_completeness': { remediationWindowDays: 14 },
    'iam.time_bounded_access_expiry': {},
    'iam.privileged_access': {},
    'agent.authority_conformance': {},
};

const CRON = { MONTH: '17 6 2 * *', QUARTER: '17 6 2 1,4,7,10 *' } as const;
const FREQUENCY = { MONTH: 'MONTHLY', QUARTER: 'QUARTERLY' } as const;
const TIMEZONE = 'UTC';

export type PilotRefusal =
    | 'TENANT_NOT_FOUND'
    | 'OWNER_NOT_A_MEMBER'
    | 'OWNER_NOT_A_PERSON'
    | 'OWNER_NOT_ACTIVE'
    | 'OWNER_NOT_SECOND_LINE'
    | 'OWNER_NOT_INDEPENDENT'
    | 'OWNER_LACKS_PERMISSION'
    | 'NAME_HELD_BY_NON_AUDITOR'
    | 'AUDITOR_OWNED_BY_ANOTHER'
    | 'AUDITOR_RETIRED'
    | 'UNKNOWN_PROCEDURE'
    | 'CONTROL_MISSING'
    | 'CONTROL_AMBIGUOUS';

export type StepOutcome = 'UNCHANGED' | 'WOULD_CHANGE' | 'CHANGED' | 'PENDING' | 'DIFFERS';

/**
 * WHICH step, as a code the page words (#4904). `step` and `detail` stay the
 * CLI's English; the page shows `detail` only as the folded technical detail.
 */
export type PilotStepKind = 'REGISTER' | 'GRANT' | 'ACTIVATE' | 'PLAN';

export interface PilotStep {
    readonly step: string;
    readonly kind: PilotStepKind;
    /** The procedure a PLAN step schedules. */
    readonly procedure?: string;
    /** Why an ACTIVATE step is waiting: SUSPENDED, UNSCORED or AI_SYSTEM_UNCLASSIFIED. */
    readonly waitingOn?: string;
    readonly outcome: StepOutcome;
    readonly detail: string;
}

export type PilotSetupResult =
    | { readonly ok: false; readonly refusal: PilotRefusal; readonly detail: string }
    | { readonly ok: true; readonly applied: boolean; readonly agentId: string | null; readonly steps: readonly PilotStep[] };

export interface PilotSetupAsOwnerOptions {
    readonly apply: boolean;
    readonly agentName?: string;
    /**
     * The member to own the auditor. Absent means the caller (#6173).
     *
     * The caller still does every write and still needs the keys for them; what
     * moves is who is ACCOUNTABLE for the agent, and therefore whose line of
     * defence and independence are read. `registerAgent` already accepts an
     * owner other than the caller and holds its own bar — the owner must be a
     * member of the tenant, and independent — so this adds no authority.
     */
    readonly ownerUserId?: string;
    /** Explicit control per procedure; a procedure not named here is mapped. */
    readonly controls?: Readonly<Record<string, string>>;
    /** How the owner is named in a refusal; the CLI passes the e-mail it was given. */
    readonly ownerLabel?: string;
    /** Receives one line per step and the run's header; silent by default. */
    readonly log?: (line: string) => void;
}

/** The kind a step's CLI label names. Exported for the tests. */
export function kindOfStep(step: string): PilotStepKind {
    if (step.startsWith('register')) return 'REGISTER';
    if (step.startsWith('grant')) return 'GRANT';
    if (step.startsWith('plan')) return 'PLAN';
    return 'ACTIVATE';
}

/**
 * The viewer's own line of defence, for the set-up page to say before the dry
 * run whether they could own the auditor (#4904). `null` when undeclared or not
 * a member. Read-only; the set-up asks it again.
 *
 * The page asks the PERMISSION half of the same question itself, in its own
 * module: one of the keys is consumed only behind the admin API, and a page may
 * read such a key only there (`admin-membership-only-keys-are-dead-elsewhere`).
 */
export async function readPilotOwnerLineOfDefence(ctx: RequestContext): Promise<string | null> {
    const membership = await runInTenantContext(ctx, (db) =>
        db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId: ctx.userId },
            select: { lineOfDefence: true },
        }),
    );
    return membership?.lineOfDefence ?? null;
}

export class PilotRefused extends Error {
    constructor(readonly refusal: PilotRefusal, detail: string) {
        super(detail);
    }
}

/** The procedure's ISO/IEC 27001:2022 Annex A identifiers, in catalogue order (a bare `A.x` inherits the standard before it). */
export function iso27001Identifiers(procedureId: LibraryV1ProcedureId): string[] {
    const out: string[] = [];
    let standard = '';
    for (const id of AUDIT_PROCEDURE_LIBRARY_V1[procedureId].controls) {
        const m = /^(.*?)\s*(A\.\d+(?:\.\d+)*)$/.exec(id);
        if (!m) {
            standard = ''; // an identifier of another kind ends the run of Annex A references
            continue;
        }
        if (m[1] !== '') standard = m[1];
        if (standard === 'ISO/IEC 27001:2022') out.push(m[2]);
    }
    return out;
}

const spellings = (annex: string) => [annex, annex.replace(/^A\./, 'A-')];

interface DesiredPlan {
    readonly procedure: LibraryV1ProcedureId;
    readonly name: string;
    readonly schedule: string;
    readonly frequency: string;
    readonly config: Record<string, unknown>;
}

function desiredPlan(procedure: LibraryV1ProcedureId, auditorAgentId: string): DesiredPlan {
    const def = AUDIT_PROCEDURE_LIBRARY_V1[procedure];
    const parameters = PILOT_PARAMETERS[procedure];
    return {
        procedure,
        name: `${PROCEDURE_PLAN_PREFIX}${def.title} (${procedure})`,
        schedule: CRON[def.periodKind],
        frequency: FREQUENCY[def.periodKind],
        config: {
            procedure,
            auditorAgentId,
            ...(Object.keys(parameters).length > 0 ? { parameters: { ...parameters } } : {}),
        },
    };
}

/** Is this stored config a procedure config naming exactly what the pilot would write? */
function sameConfig(stored: unknown, wanted: Record<string, unknown>): boolean {
    return isDeepStrictEqual(stored, wanted);
}

/**
 * Set up (or, without `apply`, report) the pilot as the caller, who becomes the
 * auditor's owner. A named refusal is returned, never thrown; anything else a
 * usecase refuses at apply is thrown as that usecase's error.
 */
export async function setUpAuditPilotAsOwner(
    ctx: RequestContext,
    opts: PilotSetupAsOwnerOptions,
): Promise<PilotSetupResult> {
    const log = opts.log ?? (() => undefined);
    try {
        return await setUp(ctx, opts, log);
    } catch (err) {
        if (err instanceof PilotRefused) {
            log(`REFUSED ${err.refusal}: ${err.message}`);
            return { ok: false, refusal: err.refusal, detail: err.message };
        }
        throw err;
    }
}

async function setUp(
    ctx: RequestContext,
    opts: PilotSetupAsOwnerOptions,
    log: (line: string) => void,
): Promise<PilotSetupResult> {
    const agentName = opts.agentName ?? DEFAULT_AUDITOR_NAME;
    const owner = opts.ownerLabel ?? 'The owner';
    const explicit = new Map<LibraryV1ProcedureId, string>();
    for (const [procedure, controlId] of Object.entries(opts.controls ?? {})) {
        if (!isLibraryV1Procedure(procedure)) {
            throw new PilotRefused('UNKNOWN_PROCEDURE', `"${procedure}" is not a library v1 procedure (${LIBRARY_V1_PROCEDURE_IDS.join(', ')}).`);
        }
        explicit.set(procedure, controlId);
    }

    /*
        ── The owner: the caller, unless the body names another member (#6173) ──

        A sole-OWNER workspace could not use this at all before. The pilot wants
        its owner on the SECOND line, and `setMembershipLineOfDefence` never
        writes one's own membership — deliberately, because "a line its holder
        declared is a claim, not a control". With one OWNER there is nobody to
        declare that owner's line, so the set-up was unreachable.

        `membership-line-of-defence.ts` names both ways out: add a second OWNER,
        "or another member owns the auditor agent". The pilot closed off the
        second by hard-coding the caller, and this opens it.

        What does NOT move: a PERSON still drives it from their own session, and
        the CALLER still needs the keys for the writes it makes, because the
        caller makes them.
    */
    if (ctx.apiKeyId !== undefined || ctx.agentId !== undefined || ctx.actorType === 'JOB') {
        throw new PilotRefused(
            'OWNER_NOT_A_PERSON',
            "A person sets the pilot up from their own session — never an API key, an agent or a job.",
        );
    }
    const ownerUserId = opts.ownerUserId ?? ctx.userId;
    const membership = await runInTenantContext(ctx, (db) =>
        db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId: ownerUserId },
            select: { status: true, lineOfDefence: true, role: true },
        }),
    );
    if (!membership && opts.ownerUserId !== undefined) {
        // A named owner who holds no membership is a different mistake from an
        // inactive one, and the refusal already existed for it.
        throw new PilotRefused('OWNER_NOT_A_MEMBER', `${owner} holds no membership of this workspace.`);
    }
    if (!membership || membership.status !== 'ACTIVE') {
        throw new PilotRefused('OWNER_NOT_ACTIVE', `${owner}'s membership is ${membership?.status ?? 'absent'}, not ACTIVE.`);
    }
    if (membership.lineOfDefence !== 'SECOND') {
        throw new PilotRefused(
            'OWNER_NOT_SECOND_LINE',
            `${owner}'s line of defence is ${membership.lineOfDefence ?? 'not declared'}; the auditor's owner is ` +
                'second line, which an OWNER declares on the members page.',
        );
    }
    const missing = [
        meetsAgentGovernanceWrite(ctx, 'agent_registry') ? null : 'admin.agent_registry',
        meetsAgentGovernanceWrite(ctx, 'agent_tool_exposure') ? null : 'admin.agent_tool_exposure',
        ctx.appPermissions.tests.create ? null : 'tests.create',
    ].filter((k): k is string => k !== null);
    if (missing.length > 0) {
        // The CALLER's keys, because the caller makes every write below. When
        // the owner is somebody else this is not about them.
        throw new PilotRefused('OWNER_LACKS_PERMISSION', `The caller does not hold ${missing.join(', ')}.`);
    }

    // ── What is already there ────────────────────────────────────────────────
    const state = await runInTenantContext(ctx, async (db) => {
        const agents = await db.registeredAgent.findMany({
            where: { tenantId: ctx.tenantId, name: agentName, deletedAt: null },
            select: { id: true, isAuditor: true, ownerUserId: true, status: true, riskTier: true },
            take: 2,
        });
        const agent = agents[0] ?? null;
        const independence = agent ? null : await evaluateOwnerIndependenceInTx(db, ctx, { ownerUserId, agentId: null });
        const tools = agent
            ? await db.registeredAgentTool.findMany({ where: { tenantId: ctx.tenantId, agentId: agent.id }, select: { toolName: true }, take: 200 })
            : [];
        const plans = agent
            ? await db.controlTestPlan.findMany({
                  where: { tenantId: ctx.tenantId, automationConfig: { path: ['auditorAgentId'], equals: agent.id } },
                  select: {
                      id: true,
                      name: true,
                      controlId: true,
                      status: true,
                      schedule: true,
                      scheduleTimezone: true,
                      automationType: true,
                      automationConfig: true,
                  },
                  take: 50,
              })
            : [];
        return { agent, independence, tools: tools.map((t) => t.toolName), plans };
    });

    if (state.agent && !state.agent.isAuditor) {
        throw new PilotRefused('NAME_HELD_BY_NON_AUDITOR', `An agent named "${agentName}" exists and is not an auditor.`);
    }
    if (state.agent && state.agent.ownerUserId !== ownerUserId) {
        throw new PilotRefused('AUDITOR_OWNED_BY_ANOTHER', `The auditor "${agentName}" is owned by another member.`);
    }
    if (state.agent?.status === 'RETIRED') {
        throw new PilotRefused('AUDITOR_RETIRED', `The auditor "${agentName}" is RETIRED; retirement is permanent, so register under another name.`);
    }
    if (state.independence && !state.independence.independent) {
        throw new PilotRefused('OWNER_NOT_INDEPENDENT', `${owner} cannot own an auditor: ${state.independence.reasons.join(', ')}.`);
    }

    // ── Which control each procedure's plan is on ────────────────────────────
    const existingPlan = new Map<LibraryV1ProcedureId, (typeof state.plans)[number]>();
    for (const p of state.plans) {
        const procedure = (p.automationConfig as { procedure?: unknown } | null)?.procedure;
        if (typeof procedure === 'string' && isLibraryV1Procedure(procedure) && !existingPlan.has(procedure)) {
            existingPlan.set(procedure, p);
        }
    }
    const targets = await runInTenantContext(ctx, async (db) => {
        const wanted = LIBRARY_V1_PROCEDURE_IDS.filter((p) => !existingPlan.has(p));
        const explicitIds = wanted.map((p) => explicit.get(p)).filter((id): id is string => id !== undefined);
        const annexes = [...new Set(wanted.filter((p) => !explicit.has(p)).flatMap(iso27001Identifiers).flatMap(spellings))];
        const controls = await db.control.findMany({
            where: {
                tenantId: ctx.tenantId,
                deletedAt: null,
                OR: [{ id: { in: explicitIds } }, { annexId: { in: annexes } }, { code: { in: annexes } }],
            },
            select: { id: true, name: true, code: true, annexId: true },
            take: 500,
        });
        const out = new Map<LibraryV1ProcedureId, { id: string; label: string }>();
        for (const procedure of wanted) {
            const named = explicit.get(procedure);
            if (named !== undefined) {
                const c = controls.find((x) => x.id === named);
                if (!c) throw new PilotRefused('CONTROL_MISSING', `The control named for ${procedure}, "${named}", is not a live control of this workspace.`);
                out.set(procedure, { id: c.id, label: `${c.code ?? c.annexId ?? c.id} "${c.name}" (named)` });
                continue;
            }
            const identifiers = iso27001Identifiers(procedure);
            let chosen: { id: string; label: string } | null = null;
            for (const annex of identifiers) {
                const forms = spellings(annex);
                const hits = controls.filter((c) => forms.includes(c.annexId ?? '') || forms.includes(c.code ?? ''));
                if (hits.length === 0) continue;
                if (hits.length > 1) {
                    throw new PilotRefused(
                        'CONTROL_AMBIGUOUS',
                        `${procedure} maps by ${annex} to ${hits.length} controls (${hits.map((h) => h.id).join(', ')}); ` +
                            'name the control it should run on.',
                    );
                }
                chosen = { id: hits[0].id, label: `${hits[0].code ?? hits[0].annexId} "${hits[0].name}" (mapped by ${annex})` };
                break;
            }
            if (!chosen) {
                throw new PilotRefused(
                    'CONTROL_MISSING',
                    `${procedure} maps to no control of this workspace by ${identifiers.join(', ')}; name the control it should run on.`,
                );
            }
            out.set(procedure, chosen);
        }
        // A plan a crash left created but never scheduled: same name, on the target, no config.
        const orphans = await db.controlTestPlan.findMany({
            where: {
                tenantId: ctx.tenantId,
                name: { in: wanted.map((p) => desiredPlan(p, '').name) },
                controlId: { in: [...out.values()].map((t) => t.id) },
                automationType: 'MANUAL',
            },
            select: { id: true, name: true, controlId: true, automationConfig: true },
            take: 50,
        });
        return { out, orphans: orphans.filter((o) => o.automationConfig === null) };
    });

    // ── Plan, then (with apply) act ──────────────────────────────────────────
    const steps: PilotStep[] = [];
    const record = (
        step: string,
        outcome: StepOutcome,
        detail: string,
        about: { kind: PilotStepKind; procedure?: string; waitingOn?: string } = { kind: kindOfStep(step) },
    ) => {
        steps.push({ step, ...about, outcome, detail });
        log(`  ${step.padEnd(36)} ${outcome.padEnd(12)} ${detail}`);
    };
    log(
        `[audit-pilot-setup] tenant ${ctx.tenantSlug ?? ctx.tenantId} · owner ${opts.ownerLabel ?? ctx.userId} ` +
            `(${membership.role}, line SECOND) · ` +
            (opts.apply ? 'APPLYING' : 'DRY RUN (pass --apply to write)'),
    );
    log(`  ${LIBRARY_V1_STATUS_SENTENCE}`);

    // 1. The auditor.
    let agentId = state.agent?.id ?? null;
    if (state.agent) {
        record('register auditor', 'UNCHANGED', `"${agentName}" ${state.agent.id} is a registered auditor (${state.agent.status})`);
    } else if (!opts.apply) {
        record('register auditor', 'WOULD_CHANGE', `would register "${agentName}" as an auditor: DRAFT, autonomy 2, WRITE_TENANT_DATA`);
    } else {
        const created = await registerAgent(ctx, {
            name: agentName,
            description:
                'The second line\'s auditor agent. Re-performs audit procedure library v1 on the control-test ' +
                'runner from raw rows, writes one workpaper per run and raises every exception as a finding ' +
                `proposal; it closes and resolves nothing. ${LIBRARY_V1_STATUS_SENTENCE}`,
            autonomyLevel: 2,
            dataAccessScope: 'WRITE_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            modelRef: null,
            ownerUserId,
            isAuditor: true,
            purpose: 'Independent re-performance of identity and agent-authority audit procedures for the second line.',
            useContext: 'Internal assurance. Proposes findings for a person to decide; makes no decision about a person.',
            provider: 'Inflect',
            deploymentRole: 'DEPLOYER',
            classification: {},
        });
        agentId = created.id;
        record('register auditor', 'CHANGED', `registered "${agentName}" ${agentId} (DRAFT)`);
    }

    // 2. The one grant.
    if (state.tools.includes(AUDITOR_PROPOSE_TOOL)) {
        record(`grant ${AUDITOR_PROPOSE_TOOL}`, 'UNCHANGED', 'held');
    } else if (!opts.apply || agentId === null) {
        record(`grant ${AUDITOR_PROPOSE_TOOL}`, 'WOULD_CHANGE', 'would grant (the only tool granted)');
    } else {
        await grantAgentTool(ctx, agentId, { toolName: AUDITOR_PROPOSE_TOOL });
        record(`grant ${AUDITOR_PROPOSE_TOOL}`, 'CHANGED', 'granted');
    }

    // 3. Activation, from DRAFT only.
    const status = state.agent?.status ?? 'DRAFT';
    const scored = state.agent?.riskTier != null;
    if (status === 'ACTIVE') {
        record('activate', 'UNCHANGED', 'ACTIVE');
    } else if (status === 'SUSPENDED') {
        record('activate', 'PENDING', 'SUSPENDED: left as it is; resuming a suspended auditor is its owner\'s act in the product', {
            kind: 'ACTIVATE',
            waitingOn: 'SUSPENDED',
        });
    } else if (!scored) {
        record('activate', 'PENDING', 'UNSCORED: complete the agent\'s risk assessment in the product, then run this again', {
            kind: 'ACTIVATE',
            waitingOn: 'UNSCORED',
        });
    } else if (!opts.apply || agentId === null) {
        record('activate', 'WOULD_CHANGE', 'would activate');
    } else {
        try {
            await activateRegisteredAgent(ctx, agentId);
            record('activate', 'CHANGED', 'ACTIVE');
        } catch (err) {
            const reason = (err as { details?: { reason?: unknown } }).details?.reason;
            if (reason === 'AI_SYSTEM_UNCLASSIFIED' || reason === 'UNSCORED') {
                record('activate', 'PENDING', `${String(reason)}: ${(err as Error).message}`, {
                    kind: 'ACTIVATE',
                    waitingOn: String(reason),
                });
            } else {
                throw err;
            }
        }
    }

    // 4. The five plans.
    for (const procedure of LIBRARY_V1_PROCEDURE_IDS) {
        const label = `plan ${procedure}`;
        const want = desiredPlan(procedure, agentId ?? '<auditor id>');
        const params = Object.entries(PILOT_PARAMETERS[procedure]).map(([k, v]) => `${k}=${v}`).join(' ') || 'no parameters';
        const existing = existingPlan.get(procedure);
        if (existing) {
            const same =
                existing.automationType === 'INTEGRATION' &&
                existing.schedule === want.schedule &&
                (existing.scheduleTimezone ?? TIMEZONE) === TIMEZONE &&
                sameConfig(existing.automationConfig, want.config);
            record(
                label,
                same ? 'UNCHANGED' : 'DIFFERS',
                same
                    ? `${existing.id} on control ${existing.controlId}, ${existing.status}, "${want.schedule}" ${TIMEZONE}, ${params}`
                    : `${existing.id} differs from the pilot's (${existing.schedule ?? 'no schedule'}, ` +
                          `${JSON.stringify(existing.automationConfig)}); left as the second line set it`,
                { kind: 'PLAN', procedure },
            );
            continue;
        }
        const target = targets.out.get(procedure)!;
        const orphan = targets.orphans.find((o) => o.name === want.name && o.controlId === target.id);
        if (!opts.apply || agentId === null) {
            record(
                label,
                'WOULD_CHANGE',
                `would ${orphan ? `schedule ${orphan.id}` : 'create and schedule'} on ${target.label}: "${want.schedule}" ${TIMEZONE}, ${params}`,
                { kind: 'PLAN', procedure },
            );
            continue;
        }
        const planId =
            orphan?.id ??
            (await createTestPlan(ctx, target.id, {
                name: want.name,
                description:
                    `Runs ${procedure} as the auditor agent and writes one audit workpaper per run. ` +
                    `Parameters agreed for the pilot on 2026-10-19. ${LIBRARY_V1_STATUS_SENTENCE}`,
                frequency: want.frequency,
                // The auditor's owner, not the caller: only they may later
                // change or stop a procedure plan (AUDIT_PROCEDURE_PLAN_OWNER_ONLY).
                ownerUserId,
            })).id;
        await scheduleTestPlan(ctx, planId, {
            schedule: want.schedule,
            scheduleTimezone: TIMEZONE,
            automationType: 'INTEGRATION',
            automationConfig: want.config,
        }, {
            // The caller may be setting the plan up for the owner it named
            // (#6173); only this first write, never a later change.
            firstSetUpByPilot: true,
        });
        record(label, 'CHANGED', `${planId} on ${target.label}: "${want.schedule}" ${TIMEZONE}, ${params}`, {
            kind: 'PLAN',
            procedure,
        });
    }

    return { ok: true, applied: opts.apply, agentId, steps };
}
