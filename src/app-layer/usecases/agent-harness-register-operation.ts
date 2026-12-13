/**
 * THE REGISTER'S OPERATION FACTS, AS A HARNESS SCANNER READS THEM (scanent
 * #86; the six owner decisions on that issue, 2026-12-13).
 *
 * The ladder's top two levels ask about OPERATION, not configuration: H4
 * "observed and stoppable", H5 "evidenced". No estate source can answer them;
 * the records exist only here. This module reads them for the agents of one
 * `get_harness_register` call and returns, per agent, an `operation` block
 * beside `enforcement`, under the same rules:
 *
 *   • THE REGISTER DECIDES EACH FACT. Every block carries `met`, decided here
 *     with the owner's windows, so the scanner maps a fact to a verdict and
 *     never recomputes a window, a rate or a threshold.
 *   • FACTS, NOT RECORDS. Counts, dates, booleans and closed vocabulary. No
 *     decision content, no receipt body, no workpaper text, no person.
 *   • `met: null` WHEN THE RECORDS COULD NOT BE READ IN FULL (a read past its
 *     cap). Null is not met: the scanner marks that criterion unanswered.
 *   • ONLY AN AFFIRMATIVE FACT MEETS A CRITERION, and zero is never complete:
 *     no receipt is not "every receipt verified", no installed ASI control is
 *     not "every control evidenced".
 *
 * Owner decisions (scanent #86, 2026-12-13):
 *   1. H4 and H5 are read through the register only; a standalone scan never
 *      reaches H4.
 *   2. Windows: the ledger 30 days (baseline and window), receipts 30, the kill
 *      drill 30, the sample audit 90, the independent audit 90.
 *   3. Every receipt in the window must verify.
 *   4. The token budget is met by the tenant's monthly budget OR a per-run cap
 *      in the agent's profile. A profile version holds no token setting today
 *      (the engine's own run ceiling binds every run alike, so it tells no
 *      agent apart), so only the monthly budget can meet it until one exists.
 *   5. ASI coverage is over the ASI controls the tenant's catalogue installed,
 *      resolved exactly as the evidence emitter resolves them.
 *   6. An agent whose profile in force names no skill, and whose runs mounted
 *      none, meets `skills`.
 *
 * Two windows the decisions did not name are this module's: the skills window
 * (30 days, the ledger's) and how recent an ASI artefact must be to be current
 * (its period ended within 30 days).
 *
 * TWO FACTS ARE THE TENANT'S, NOT THE AGENT'S, and say so (`tenantFact`):
 *   • the kill-switch drill stops a drill agent, never every live agent, so
 *     "drilled" means this tenant's switch works and reaches this agent;
 *   • the independent audit's procedures sample IAM populations (leavers,
 *     recertifications, grants), not an agent, so "audited" means this
 *     tenant's controls are audited by an independent auditor and internal
 *     audit reviewed that work.
 *
 * ATTRIBUTION is Inflect's binding, never a record's claim: a receipt is the
 * agent's whose SUBMITTING key is bound to it (`mcpKeyId`), never pipelock's
 * `agentId`; a decision is the agent `logAiDecision` stamped.
 *
 * READ-ONLY: `findMany` and `groupBy`, inside the caller's tenant transaction,
 * no read inside a loop.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '../types';
import { resolveTargetControls } from './agentic-evidence-emission';
import {
    ARTEFACT_KIND_DECISIONS_PER_AGENT,
    ARTEFACT_KIND_RECEIPTS_PER_AGENT,
} from '@/lib/agentic/evidence-artefact';
import { evaluateAuditorIndependence, type LineOfDefenceValue } from '@/lib/agentic/auditor-independence';

const DAY_MS = 86_400_000;

/** The windows each fact is judged over, in days (owner decision 2, plus this module's two). */
export const OPERATION_WINDOW_DAYS = {
    ledgerBaseline: 30,
    ledger: 30,
    receipts: 30,
    killDrill: 30,
    skills: 30,
    asiCoverage: 30,
    sampleAudit: 90,
    independentAudit: 90,
} as const;

/** Rows one record read considers. One past it makes that fact unread (`met: null`). */
export const HARNESS_REGISTER_OPERATION_ROWS_CAP = 5000;

/** The per-agent evidence kinds `evidence` asks for, both for the last closed month. */
export const OPERATION_EVIDENCE_KINDS = [ARTEFACT_KIND_RECEIPTS_PER_AGENT, ARTEFACT_KIND_DECISIONS_PER_AGENT] as const;

/** A requirement code of the OWASP agentic (ASI) family, as the catalogue spells it. */
const ASI_CODE = /^ASI\d{2}$/;

export interface HarnessRegisterOperation {
    /** `H4.ledger_baseline`: decision records spanning the baseline, and one in the window. */
    readonly decisionLog: {
        readonly baselineDays: number;
        readonly windowDays: number;
        readonly firstAt: string | null;
        readonly lastAt: string | null;
        readonly countInWindow: number;
        readonly met: boolean;
    };
    /** `H4.receipts`: at least one receipt in the window, and every one verified. */
    readonly receipts: {
        readonly windowDays: number;
        readonly inWindow: number | null;
        readonly verifiedInWindow: number | null;
        readonly met: boolean | null;
    };
    /** `H4.kill_switch_drilled`: the last completed drill passed, recently, with the AGENT scope honoured. */
    readonly killDrill: {
        readonly windowDays: number;
        readonly tenantFact: true;
        readonly lastAt: string | null;
        readonly lastOutcome: string | null;
        readonly lastPassedAt: string | null;
        readonly agentScopeHonoured: boolean;
        readonly callsAfterKill: number | null;
        readonly met: boolean;
    };
    /** `H4.token_budget`: a monthly budget is set for the tenant (decision 4). */
    readonly tokenBudget: {
        readonly monthly: boolean;
        readonly met: boolean;
    };
    /** `H5.asi_coverage`: every installed ASI control has a current artefact for this agent or the tenant. */
    readonly asiCoverage: {
        readonly windowDays: number;
        readonly controls: number | null;
        readonly evidenced: number | null;
        readonly met: boolean | null;
    };
    /** `H5.evidence_emitted`: both per-agent kinds exist for the last closed month, all APPROVED. */
    readonly evidence: {
        readonly lastClosedMonth: string;
        readonly kinds: number | null;
        readonly approved: boolean | null;
        readonly met: boolean | null;
    };
    /** `H5.skills_evaluated`: runs mounted skills through the gate, or the profile names none and none mounted. */
    readonly skills: {
        readonly windowDays: number;
        readonly mounted: number | null;
        readonly profileNamesNone: boolean;
        readonly met: boolean | null;
    };
    /** `H5.sample_audit`: at least one sampled proposal of this agent answered in the window. */
    readonly sampleAudit: {
        readonly windowDays: number;
        readonly drawn: number | null;
        readonly answered: number | null;
        readonly disagreements: number | null;
        readonly met: boolean | null;
    };
    /** `H5.independent_audit`: an independent auditor's workpaper in the window, and internal audit reviewed its sample. */
    readonly independentAudit: {
        readonly windowDays: number;
        readonly tenantFact: true;
        readonly lastWorkpaperAt: string | null;
        readonly reviewed: boolean | null;
        readonly met: boolean | null;
    };
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const since = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);

/** The last closed UTC month: its first instant and its `YYYY-MM` label. */
export function lastClosedMonth(now: Date): { start: Date; label: string } {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    return { start, label: start.toISOString().slice(0, 7) };
}

/** The names a stored `WorkflowRun.mountedSkills` pins, or null when it is not a pin list. */
function pinnedNames(value: unknown): string[] | null {
    if (!Array.isArray(value)) return null;
    const names: string[] = [];
    for (const p of value) {
        const name = p && typeof p === 'object' ? (p as { name?: unknown }).name : undefined;
        if (typeof name !== 'string') return null;
        names.push(name);
    }
    return names;
}

export async function readHarnessRegisterOperation(
    db: PrismaTx,
    ctx: RequestContext,
    agents: readonly { readonly id: string }[],
    now: Date,
): Promise<Map<string, HarnessRegisterOperation>> {
    const ids = agents.map((a) => a.id);
    const out = new Map<string, HarnessRegisterOperation>();
    if (ids.length === 0) return out;
    const tenantId = ctx.tenantId;
    const CAP = HARNESS_REGISTER_OPERATION_ROWS_CAP;
    const W = OPERATION_WINDOW_DAYS;
    const month = lastClosedMonth(now);

    const [
        decisionSpan,
        decisionWindow,
        agentKeys,
        drills,
        passedDrills,
        settings,
        evidenceRows,
        profiles,
        runs,
        samples,
        workpapers,
        targets,
    ] = await Promise.all([
        db.aiDecisionLog.groupBy({
            by: ['agentId'],
            where: { tenantId, agentId: { in: ids } },
            _min: { createdAt: true },
            _max: { createdAt: true },
        }),
        db.aiDecisionLog.groupBy({
            by: ['agentId'],
            where: { tenantId, agentId: { in: ids }, createdAt: { gte: since(now, W.ledger) } },
            _count: { _all: true },
        }),
        // Every key ever bound to the agent: a receipt submitted by a key since
        // revoked is still that agent's.
        db.tenantApiKey.findMany({
            where: { tenantId, agentId: { in: ids } },
            orderBy: { id: 'asc' },
            take: CAP + 1,
            select: { id: true, agentId: true },
        }),
        db.agentKillSwitchDrill.findMany({
            where: { tenantId, completedAt: { not: null } },
            orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
            take: 1,
            select: { startedAt: true, outcome: true, scopesHonoured: true, toolCallsAfterKill: true },
        }),
        db.agentKillSwitchDrill.findMany({
            where: { tenantId, completedAt: { not: null }, outcome: 'PASSED' },
            orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
            take: 1,
            select: { startedAt: true },
        }),
        db.tenantSecuritySettings.findMany({
            where: { tenantId },
            take: 1,
            select: { agentMonthlyTokenBudget: true },
        }),
        db.agenticEvidenceArtefact.findMany({
            where: {
                tenantId,
                agentId: { in: ids },
                kind: { in: [...OPERATION_EVIDENCE_KINDS] },
                periodStart: month.start,
                status: 'CURRENT',
            },
            orderBy: { id: 'asc' },
            take: CAP + 1,
            select: { agentId: true, kind: true, evidence: { select: { status: true } } },
        }),
        db.agentProfile.findMany({
            where: { tenantId, agentId: { in: ids }, currentApprovedVersion: { not: null } },
            take: ids.length,
            select: { id: true, agentId: true, currentApprovedVersion: true },
        }),
        // Runs that recorded a mount at all, in the window. `[]` is "mounted nothing".
        db.workflowRun.findMany({
            where: { tenantId, agentId: { in: ids }, startedAt: { gte: since(now, W.skills) } },
            orderBy: { id: 'asc' },
            take: CAP + 1,
            select: { agentId: true, mountedSkills: true },
        }),
        db.agentProposalSampleAudit.findMany({
            where: { tenantId, sampledAt: { gte: since(now, W.sampleAudit) }, proposal: { agentId: { in: ids } } },
            orderBy: { id: 'asc' },
            take: CAP + 1,
            select: { outcome: true, proposal: { select: { agentId: true } } },
        }),
        db.auditWorkpaper.findMany({
            where: { tenantId, createdAt: { gte: since(now, W.independentAudit) } },
            orderBy: { id: 'asc' },
            take: CAP + 1,
            select: { id: true, auditorAgentId: true, createdAt: true },
        }),
        resolveTargetControls(db, ctx),
    ]);

    // ── Receipts: one count per key and verdict, through the agent's keys. ──
    const keysRead = agentKeys.length <= CAP;
    const agentOfKey = new Map(agentKeys.slice(0, CAP).map((k) => [k.id, k.agentId]));
    const receiptGroups =
        keysRead && agentOfKey.size > 0
            ? await db.agentActionReceipt.groupBy({
                  by: ['mcpKeyId', 'verified'],
                  where: { tenantId, mcpKeyId: { in: [...agentOfKey.keys()] }, occurredAt: { gte: since(now, W.receipts) } },
                  _count: { _all: true },
              })
            : [];
    const receiptsBy = new Map<string, { all: number; verified: number }>();
    for (const g of receiptGroups) {
        const agentId = g.mcpKeyId ? agentOfKey.get(g.mcpKeyId) : undefined;
        if (!agentId) continue;
        const r = receiptsBy.get(agentId) ?? { all: 0, verified: 0 };
        r.all += g._count._all;
        if (g.verified) r.verified += g._count._all;
        receiptsBy.set(agentId, r);
    }

    // ── ASI coverage: the installed ASI controls, then their current artefacts. ──
    const asiControls = new Set<string>();
    for (const list of targets.byKind.values()) {
        for (const c of list) if (ASI_CODE.test(c.requirementCode)) asiControls.add(c.id);
    }
    const asiArtefacts =
        asiControls.size > 0
            ? await db.agenticEvidenceArtefact.findMany({
                  where: {
                      tenantId,
                      controlId: { in: [...asiControls] },
                      status: 'CURRENT',
                      periodEnd: { gte: since(now, W.asiCoverage) },
                      OR: [{ agentId: null }, { agentId: { in: ids } }],
                  },
                  orderBy: { id: 'asc' },
                  take: CAP + 1,
                  select: { controlId: true, agentId: true },
              })
            : [];
    const asiRead = asiArtefacts.length <= CAP;
    const tenantWideAsi = new Set<string>();
    const agentAsi = new Map<string, Set<string>>();
    for (const a of asiArtefacts) {
        if (a.agentId === null) tenantWideAsi.add(a.controlId);
        else agentAsi.set(a.agentId, (agentAsi.get(a.agentId) ?? new Set()).add(a.controlId));
    }

    // ── Skills: what the profile in force names. ──
    const versions = profiles.length
        ? await db.agentProfileVersion.findMany({
              where: {
                  tenantId,
                  OR: profiles.map((p) => ({ profileId: p.id, version: p.currentApprovedVersion as number })),
              },
              take: profiles.length,
              select: { profileId: true, skillRefs: true },
          })
        : [];
    const agentOfProfile = new Map(profiles.map((p) => [p.id, p.agentId]));
    const namesNone = new Set(
        versions
            .filter((v) => Array.isArray(v.skillRefs) && v.skillRefs.length === 0)
            .map((v) => agentOfProfile.get(v.profileId))
            .filter((a): a is string => typeof a === 'string'),
    );
    const runsRead = runs.length <= CAP;
    const mountedBy = new Map<string, Set<string>>();
    let runPinsReadable = true;
    for (const r of runs.slice(0, CAP)) {
        if (r.agentId === null || r.mountedSkills === null) continue;
        const names = pinnedNames(r.mountedSkills);
        if (names === null) {
            runPinsReadable = false;
            continue;
        }
        const set = mountedBy.get(r.agentId) ?? new Set<string>();
        for (const n of names) set.add(n);
        mountedBy.set(r.agentId, set);
    }
    const skillsRead = runsRead && runPinsReadable;

    // ── Independent audit: workpapers by an ACTIVE, independent auditor. ──
    const workpapersRead = workpapers.length <= CAP;
    const auditorIds = [...new Set(workpapers.slice(0, CAP).map((w) => w.auditorAgentId))];
    const auditors = auditorIds.length
        ? await db.registeredAgent.findMany({
              where: { tenantId, id: { in: auditorIds } },
              take: auditorIds.length,
              select: { id: true, status: true, isAuditor: true, ownerUserId: true, deletedAt: true },
          })
        : [];
    const ownerIds = [...new Set(auditors.map((a) => a.ownerUserId))];
    const [owners, ownedAudited] = ownerIds.length
        ? await Promise.all([
              db.tenantMembership.findMany({
                  where: { tenantId, userId: { in: ownerIds } },
                  take: ownerIds.length,
                  select: { userId: true, status: true, lineOfDefence: true },
              }),
              // The audited agents each owner owns: `isAuditedAgent`'s predicate.
              db.registeredAgent.findMany({
                  where: { tenantId, ownerUserId: { in: ownerIds }, isAuditor: false, status: { not: 'RETIRED' }, deletedAt: null },
                  orderBy: { id: 'asc' },
                  take: CAP + 1,
                  select: { id: true, ownerUserId: true },
              }),
          ])
        : [[], []];
    const independenceRead = ownedAudited.length <= CAP;
    const ownerById = new Map(owners.map((o) => [o.userId, o]));
    const auditedByOwner = new Map<string, string[]>();
    for (const a of ownedAudited.slice(0, CAP)) {
        auditedByOwner.set(a.ownerUserId, [...(auditedByOwner.get(a.ownerUserId) ?? []), a.id]);
    }
    const independentAuditors = new Set(
        auditors
            .filter((a) => a.isAuditor && String(a.status) === 'ACTIVE' && a.deletedAt === null)
            .filter((a) => {
                const owner = ownerById.get(a.ownerUserId);
                return evaluateAuditorIndependence({
                    membershipStatus: owner ? String(owner.status) : null,
                    lineOfDefence: (owner?.lineOfDefence ?? null) as LineOfDefenceValue | null,
                    auditedAgentIds: auditedByOwner.get(a.ownerUserId) ?? [],
                }).independent;
            })
            .map((a) => a.id),
    );
    const qualifying = workpapers.slice(0, CAP).filter((w) => independentAuditors.has(w.auditorAgentId));
    const reviews = qualifying.length
        ? await db.auditWorkpaperSampleReview.findMany({
              where: {
                  tenantId,
                  workpaperId: { in: qualifying.map((w) => w.id) },
                  outcome: { not: 'PENDING' },
                  reviewedAt: { gte: since(now, W.independentAudit) },
              },
              take: 1,
              select: { workpaperId: true },
          })
        : [];
    const lastWorkpaper = qualifying.reduce<Date | null>((m, w) => (m === null || w.createdAt > m ? w.createdAt : m), null);
    const auditRead = workpapersRead && independenceRead;
    const independentAudit: HarnessRegisterOperation['independentAudit'] = {
        windowDays: W.independentAudit,
        tenantFact: true,
        lastWorkpaperAt: auditRead ? iso(lastWorkpaper) : null,
        reviewed: auditRead ? reviews.length > 0 : null,
        met: auditRead ? qualifying.length > 0 && reviews.length > 0 : null,
    };

    // ── The kill drill and the budget: the tenant's. ──
    const drill = drills[0] ?? null;
    const agentScopeHonoured = drill !== null && drill.scopesHonoured.includes('AGENT');
    const killDrill: HarnessRegisterOperation['killDrill'] = {
        windowDays: W.killDrill,
        tenantFact: true,
        lastAt: iso(drill?.startedAt),
        lastOutcome: drill?.outcome ?? null,
        lastPassedAt: iso(passedDrills[0]?.startedAt),
        agentScopeHonoured,
        callsAfterKill: drill?.toolCallsAfterKill ?? null,
        met:
            drill !== null &&
            drill.outcome === 'PASSED' &&
            drill.startedAt >= since(now, W.killDrill) &&
            agentScopeHonoured &&
            drill.toolCallsAfterKill === 0,
    };
    const budget = settings[0]?.agentMonthlyTokenBudget ?? null;
    const monthly = budget !== null && budget > 0;

    const spanBy = new Map(decisionSpan.map((g) => [g.agentId, g]));
    const windowBy = new Map(decisionWindow.map((g) => [g.agentId, g._count._all]));
    const evidenceRead = evidenceRows.length <= CAP;
    const evidenceBy = new Map<string, { kinds: Set<string>; allApproved: boolean }>();
    for (const e of evidenceRows.slice(0, CAP)) {
        if (e.agentId === null) continue;
        const v = evidenceBy.get(e.agentId) ?? { kinds: new Set<string>(), allApproved: true };
        v.kinds.add(e.kind);
        if (String(e.evidence.status) !== 'APPROVED') v.allApproved = false;
        evidenceBy.set(e.agentId, v);
    }
    const samplesRead = samples.length <= CAP;
    const samplesBy = new Map<string, { drawn: number; answered: number; disagreements: number }>();
    for (const s of samples.slice(0, CAP)) {
        const agentId = s.proposal.agentId;
        if (!agentId) continue;
        const v = samplesBy.get(agentId) ?? { drawn: 0, answered: 0, disagreements: 0 };
        v.drawn += 1;
        if (String(s.outcome) !== 'PENDING') v.answered += 1;
        if (String(s.outcome) === 'DISSENTED') v.disagreements += 1;
        samplesBy.set(agentId, v);
    }

    for (const id of ids) {
        const span = spanBy.get(id);
        const firstAt = span?._min.createdAt ?? null;
        const lastAt = span?._max.createdAt ?? null;
        const countInWindow = windowBy.get(id) ?? 0;

        const r = receiptsBy.get(id) ?? { all: 0, verified: 0 };

        const evidenced = asiRead
            ? [...asiControls].filter((c) => tenantWideAsi.has(c) || (agentAsi.get(id)?.has(c) ?? false)).length
            : null;

        const ev = evidenceBy.get(id);
        const kinds = ev ? ev.kinds.size : 0;
        const approved = ev ? ev.allApproved : false;

        const mounted = mountedBy.get(id)?.size ?? 0;
        const profileNamesNone = namesNone.has(id);

        const sa = samplesBy.get(id) ?? { drawn: 0, answered: 0, disagreements: 0 };

        out.set(id, {
            decisionLog: {
                baselineDays: W.ledgerBaseline,
                windowDays: W.ledger,
                firstAt: iso(firstAt),
                lastAt: iso(lastAt),
                countInWindow,
                met:
                    firstAt !== null &&
                    lastAt !== null &&
                    firstAt <= since(now, W.ledgerBaseline) &&
                    lastAt >= since(now, W.ledger) &&
                    countInWindow > 0,
            },
            receipts: {
                windowDays: W.receipts,
                inWindow: keysRead ? r.all : null,
                verifiedInWindow: keysRead ? r.verified : null,
                // At least one, in ONE expression with "every": zero receipts prove nothing.
                met: keysRead ? r.all > 0 && r.verified === r.all : null,
            },
            killDrill,
            tokenBudget: { monthly, met: monthly },
            asiCoverage: {
                windowDays: W.asiCoverage,
                controls: asiRead ? asiControls.size : null,
                evidenced,
                met: evidenced === null ? null : asiControls.size > 0 && evidenced === asiControls.size,
            },
            evidence: {
                lastClosedMonth: month.label,
                kinds: evidenceRead ? kinds : null,
                approved: evidenceRead ? approved : null,
                met: evidenceRead ? kinds === OPERATION_EVIDENCE_KINDS.length && approved : null,
            },
            skills: {
                windowDays: W.skills,
                mounted: skillsRead ? mounted : null,
                profileNamesNone,
                // A pin is written only after the mount gate passed the skill's
                // evaluation record, so a mounted skill is an evaluated one.
                met: skillsRead ? mounted > 0 || profileNamesNone : null,
            },
            sampleAudit: {
                windowDays: W.sampleAudit,
                drawn: samplesRead ? sa.drawn : null,
                answered: samplesRead ? sa.answered : null,
                disagreements: samplesRead ? sa.disagreements : null,
                met: samplesRead ? sa.answered > 0 : null,
            },
            independentAudit,
        });
    }
    return out;
}
