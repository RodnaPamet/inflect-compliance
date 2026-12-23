/**
 * The stored facts about agents' spending authority, read once and cut by agent
 * (Agent Pay 3.1 and 3.2, docs/ai-architecture/mastercard-agent-pay.md).
 *
 * Read-only. Two callers read through here so they cannot disagree: the evidence
 * emitter (one artefact per agent per month) and the governance pack's spending
 * report. What each may PRINT is decided by the pure
 * `src/lib/agentic/spending-authority-evidence.ts` and by the report; this file
 * keeps a wider field out by not selecting it: no token requestor or reference,
 * no merchant name past a count, no person, no kill reason, no finding text.
 *
 * ── A MONTH THAT HAS ENDED ─────────────────────────────────────────────────
 *
 * An envelope is one row changed in place, so what it says today is not what it
 * said in a month that ended. `loadSpendingAuthorityMonth` therefore leaves out
 * every agent one of whose envelopes changed at or after the month's end. For the
 * month still open that is nobody. For a closed one it keeps the artefact the
 * month's last pass wrote, rather than printing December's limits as October's.
 */
import type { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import type { ArtefactPeriod } from '@/lib/agentic/evidence-artefact';
import { parseStoredHarnessSources } from '@/lib/agentic/harness-contract';
import { HARNESS_FINDING_SOURCE_KIND, spendingUndeclaredRefOf } from '@/lib/agentic/harness-findings';
import { harnessScanCompleteness } from '@/lib/agentic/harness-read-model';
import { isOwnerDepartedKill } from '@/lib/agentic/owner-orphan';
import {
    paymentDiscoveryBasis,
    type PaymentDiscoveryBasis,
    type PaymentDiscoveryScanner,
} from '@/lib/agentic/payment-discovery-basis';
import {
    SPENDING_AUTHORITY_WIDENED_FINDING_SOURCE_KIND,
    SPENDING_RAILS,
    spendingWidenedRefOf,
} from '@/lib/agentic/spending-authority';
import {
    SPENDING_ACTS,
    isSpendingAct,
    type SpendingActFact,
    type SpendingAuthorityFacts,
    type SpendingEnvelopeFact,
    type SpendingFindingFact,
    type SpendingKillFact,
} from '@/lib/agentic/spending-authority-evidence';
import type { RequestContext } from '../types';

/** Bound on the scanners holding a trusted key one basis reads. A tenant trusts a handful. */
const SCANNER_CAP = 200;
/** Bounds on one month's acts, findings and kills; one past each is read to know. */
const ACT_CAP = 5_000;
const FINDING_CAP = 5_000;
const KILL_CAP = 1_000;

/**
 * What a zero of undeclared payment rests on, over a window of scans.
 *
 * `end: null` asks about now: every scanner whose key is trusted today, and its
 * latest scan since `start`. A period asks about the scanners that held a trusted
 * key at some moment of it, exactly as the harness month does.
 */
export async function loadPaymentDiscoveryBasis(
    db: PrismaTx,
    ctx: RequestContext,
    window: { readonly start: Date; readonly end: Date | null },
): Promise<PaymentDiscoveryBasis> {
    const { start, end } = window;
    const holders = await db.agentHarnessScannerKey.findMany({
        where: {
            tenantId: ctx.tenantId,
            ...(end === null
                ? { revokedAt: null }
                : { createdAt: { lt: end }, OR: [{ revokedAt: null }, { revokedAt: { gt: start } }] }),
        },
        select: { agentId: true },
        distinct: ['agentId'],
        orderBy: { agentId: 'asc' },
        take: SCANNER_CAP + 1,
    });
    const scannerIds = holders.slice(0, SCANNER_CAP).map((h) => h.agentId);

    // The latest scan of each scanner by the moment it describes, then the
    // ingest's tiebreak: the order the harness matrix and the harness month use.
    const newest = scannerIds.length === 0
        ? []
        : await db.agentHarnessScan.groupBy({
              by: ['scannerAgentId'],
              where: {
                  tenantId: ctx.tenantId,
                  scannerAgentId: { in: scannerIds },
                  asOf: end === null ? { gte: start } : { gte: start, lt: end },
              },
              _max: { asOf: true },
          });
    const instants = newest.flatMap((n) =>
        n._max.asOf === null ? [] : [{ scannerAgentId: n.scannerAgentId, asOf: n._max.asOf }],
    );
    const scans = instants.length === 0
        ? []
        : await db.agentHarnessScan.findMany({
              where: { tenantId: ctx.tenantId, OR: instants },
              select: { scannerAgentId: true, contract: true, complete: true, agentCount: true, sourcesJson: true },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              take: SCANNER_CAP * 2,
          });

    const latest = new Map<string, PaymentDiscoveryScanner['latest']>();
    for (const scan of scans) {
        if (latest.has(scan.scannerAgentId)) continue;
        const sources = parseStoredHarnessSources(scan.sourcesJson);
        latest.set(scan.scannerAgentId, {
            contract: scan.contract,
            completeness: harnessScanCompleteness({
                complete: scan.complete,
                agentCount: scan.agentCount,
                sourcesReadable: sources !== null,
            }),
            sources: sources === null ? null : sources.map((s) => ({ kind: s.kind, rows: s.rows })),
        });
    }

    return paymentDiscoveryBasis({
        scanners: scannerIds.map((scannerAgentId) => ({ scannerAgentId, latest: latest.get(scannerAgentId) ?? null })),
        truncated: holders.length > SCANNER_CAP,
    });
}

/**
 * The findings about these agents' spending: a payment client nobody declared
 * (raised by the harness ingest) and authority declared or widened while the
 * agent was active. Both name the agent in their key, never in a column.
 */
export async function loadSpendingFindings(
    db: PrismaTx,
    ctx: RequestContext,
    agentIds: readonly string[],
    narrow: Prisma.FindingWhereInput,
): Promise<{ readonly byAgent: ReadonlyMap<string, readonly SpendingFindingFact[]>; readonly truncated: boolean }> {
    const undeclared = new Map(agentIds.map((agentId) => [spendingUndeclaredRefOf(agentId), { agentId, rail: null }]));
    const widened = new Map(
        agentIds.flatMap((agentId) => SPENDING_RAILS.map((rail) => [spendingWidenedRefOf(agentId, rail), { agentId, rail }] as const)),
    );
    if (undeclared.size === 0) return { byAgent: new Map(), truncated: false };

    const rows = await db.finding.findMany({
        where: {
            AND: [
                {
                    tenantId: ctx.tenantId,
                    deletedAt: null,
                    OR: [
                        { sourceKind: HARNESS_FINDING_SOURCE_KIND, sourceRef: { in: [...undeclared.keys()] } },
                        { sourceKind: SPENDING_AUTHORITY_WIDENED_FINDING_SOURCE_KIND, sourceRef: { in: [...widened.keys()] } },
                    ],
                },
                narrow,
            ],
        },
        select: { id: true, sourceKind: true, sourceRef: true, severity: true, status: true, createdAt: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: FINDING_CAP + 1,
    });

    const byAgent = new Map<string, SpendingFindingFact[]>();
    for (const row of rows.slice(0, FINDING_CAP)) {
        const isUndeclared = row.sourceKind === HARNESS_FINDING_SOURCE_KIND;
        const subject = (isUndeclared ? undeclared : widened).get(row.sourceRef ?? '');
        if (subject === undefined) continue;
        push(byAgent, subject.agentId, {
            fact: 'FINDING',
            id: row.id,
            about: isUndeclared ? 'PAYS_WITHOUT_DECLARATION' : 'DECLARED_OR_WIDENED_WHILE_ACTIVE',
            rail: subject.rail,
            severity: row.severity,
            status: row.status,
            raisedAt: row.createdAt.toISOString(),
        });
    }
    return { byAgent, truncated: rows.length > FINDING_CAP };
}

export interface SpendingAuthorityMonth {
    readonly byAgent: ReadonlyMap<string, SpendingAuthorityFacts>;
    /** More agents hold an envelope than `agentCap`; the first by id are here. */
    readonly pastCap: boolean;
}

/**
 * Every agent that held an envelope at some moment of the month and is still on
 * the register, with the month's facts about it. One read of each table, cut in
 * memory; never a read per agent.
 */
export async function loadSpendingAuthorityMonth(
    db: PrismaTx,
    ctx: RequestContext,
    period: ArtefactPeriod,
    agentCap: number,
): Promise<SpendingAuthorityMonth> {
    const rows = await db.agentSpendingAuthority.findMany({
        where: {
            tenantId: ctx.tenantId,
            createdAt: { lt: period.end },
            OR: [{ status: { not: 'WITHDRAWN' } }, { withdrawnAt: { gte: period.start } }],
            // A retired agent gets nothing CURRENT; the write and a trigger
            // refuse it too, because it may retire after this read.
            agent: { deletedAt: null, status: { not: 'RETIRED' } },
        },
        select: {
            id: true,
            agentId: true,
            rail: true,
            status: true,
            perTransactionLimitMinor: true,
            periodBudgetMinor: true,
            budgetPeriod: true,
            currency: true,
            // Counted below, and not carried further.
            merchantDomains: true,
            merchantCategoryCodes: true,
            expiresAt: true,
            declaredAt: true,
            reviewedAt: true,
            suspensionRequestedAt: true,
            withdrawnAt: true,
            updatedAt: true,
            agent: { select: { createdAt: true } },
        },
        orderBy: [{ agentId: 'asc' }, { rail: 'asc' }],
        // One envelope per agent and rail (a unique key), and one agent more than the cap.
        take: (agentCap + 1) * SPENDING_RAILS.length,
    });

    const changedSince = new Set(rows.filter((r) => r.updatedAt >= period.end).map((r) => r.agentId));
    const all = [...new Set(rows.map((r) => r.agentId))].filter((id) => !changedSince.has(id));
    const agentIds = all.slice(0, agentCap);
    if (agentIds.length === 0) return { byAgent: new Map(), pastCap: false };

    const kept = new Set(agentIds);
    const envelopes = new Map<string, SpendingEnvelopeFact[]>();
    const agentOfEnvelope = new Map<string, string>();
    const registeredAt = new Map<string, Date>();
    for (const r of rows) {
        if (!kept.has(r.agentId)) continue;
        agentOfEnvelope.set(r.id, r.agentId);
        registeredAt.set(r.agentId, r.agent.createdAt);
        push(envelopes, r.agentId, {
            fact: 'ENVELOPE',
            id: r.id,
            rail: r.rail,
            status: r.status,
            perTransactionLimitMinor: r.perTransactionLimitMinor.toString(),
            periodBudgetMinor: r.periodBudgetMinor.toString(),
            budgetPeriod: r.budgetPeriod,
            currency: r.currency,
            merchantDomainCount: r.merchantDomains.length,
            merchantCategoryCodeCount: r.merchantCategoryCodes.length,
            expiresAt: r.expiresAt.toISOString(),
            declaredAt: r.declaredAt.toISOString(),
            reviewedAt: r.reviewedAt?.toISOString() ?? null,
            suspensionRequestedAt: r.suspensionRequestedAt?.toISOString() ?? null,
            withdrawnAt: r.withdrawnAt?.toISOString() ?? null,
        });
    }

    const acts = await loadActs(db, ctx, period, agentOfEnvelope);
    const findings = await loadSpendingFindings(db, ctx, agentIds, {
        createdAt: { lt: period.end },
        OR: [{ status: { not: 'CLOSED' } }, { createdAt: { gte: period.start } }, { updatedAt: { gte: period.start } }],
    });
    const kills = await loadKills(db, ctx, period, registeredAt);
    const basis = await loadPaymentDiscoveryBasis(db, ctx, period);

    const byAgent = new Map<string, SpendingAuthorityFacts>();
    for (const agentId of agentIds) {
        byAgent.set(agentId, {
            envelopes: envelopes.get(agentId) ?? [],
            acts: acts.byAgent.get(agentId) ?? [],
            findings: findings.byAgent.get(agentId) ?? [],
            kills: kills.byAgent.get(agentId) ?? [],
            discovery: { fact: 'DISCOVERY', basis },
            bounds: {
                fact: 'BOUNDS',
                actsTruncated: acts.truncated,
                findingsTruncated: findings.truncated,
                killsTruncated: kills.truncated,
            },
        });
    }
    return { byAgent, pastCap: all.length > agentCap };
}

/**
 * The month's acts on these envelopes, from the audit trail: an envelope row
 * holds only its latest declaration and review, so an earlier one of the month
 * is nowhere else. Only the id, the action and the moment are selected.
 */
async function loadActs(
    db: PrismaTx,
    ctx: RequestContext,
    period: ArtefactPeriod,
    agentOfEnvelope: ReadonlyMap<string, string>,
): Promise<{ byAgent: Map<string, SpendingActFact[]>; truncated: boolean }> {
    const rows = await db.auditLog.findMany({
        where: {
            tenantId: ctx.tenantId,
            entity: 'AgentSpendingAuthority',
            entityId: { in: [...agentOfEnvelope.keys()] },
            action: { in: [...SPENDING_ACTS] },
            createdAt: { gte: period.start, lt: period.end },
        },
        select: { id: true, entityId: true, action: true, createdAt: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: ACT_CAP + 1,
    });
    const byAgent = new Map<string, SpendingActFact[]>();
    for (const row of rows.slice(0, ACT_CAP)) {
        const agentId = agentOfEnvelope.get(row.entityId);
        if (agentId === undefined || !isSpendingAct(row.action)) continue;
        push(byAgent, agentId, {
            fact: 'ACT',
            id: row.id,
            envelopeId: row.entityId,
            act: row.action,
            at: row.createdAt.toISOString(),
        });
    }
    return { byAgent, truncated: rows.length > ACT_CAP };
}

/**
 * The kills in force at some moment of the month that stopped each agent: its
 * own, the workspace's and the platform's. A wider kill lifted before the agent
 * was registered never reached it.
 */
async function loadKills(
    db: PrismaTx,
    ctx: RequestContext,
    period: ArtefactPeriod,
    registeredAt: ReadonlyMap<string, Date>,
): Promise<{ byAgent: Map<string, SpendingKillFact[]>; truncated: boolean }> {
    const inMonth = {
        engagedAt: { lt: period.end },
        OR: [{ liftedAt: null }, { liftedAt: { gte: period.start } }],
    };
    const own = await db.agentKillSwitch.findMany({
        where: {
            tenantId: ctx.tenantId,
            AND: [inMonth, { OR: [{ agentId: null }, { agentId: { in: [...registeredAt.keys()] } }] }],
        },
        select: { id: true, agentId: true, reasonCode: true, engagedAt: true, liftedAt: true },
        orderBy: [{ engagedAt: 'asc' }, { id: 'asc' }],
        take: KILL_CAP + 1,
    });
    const platform = await db.platformAgentKillSwitch.findMany({
        where: inMonth,
        select: { id: true, engagedAt: true, liftedAt: true },
        orderBy: [{ engagedAt: 'asc' }, { id: 'asc' }],
        take: KILL_CAP + 1,
    });

    interface StoredKill {
        readonly id: string;
        readonly engagedAt: Date;
        readonly liftedAt: Date | null;
        readonly reasonCode?: string | null;
    }
    const byAgent = new Map<string, SpendingKillFact[]>();
    const reached = (agentId: string, reach: SpendingKillFact['reach'], kill: StoredKill) =>
        push(byAgent, agentId, {
            fact: 'KILL',
            id: kill.id,
            reach,
            ownerDeparted: isOwnerDepartedKill(kill),
            engagedAt: kill.engagedAt.toISOString(),
            // As the month saw it: a lift after the month ended is the next one's.
            liftedAt: kill.liftedAt === null || kill.liftedAt >= period.end ? null : kill.liftedAt.toISOString(),
        });
    const everyAgent = (reach: SpendingKillFact['reach'], kill: StoredKill) => {
        for (const [agentId, since] of registeredAt) {
            if (kill.liftedAt === null || kill.liftedAt > since) reached(agentId, reach, kill);
        }
    };
    for (const kill of own.slice(0, KILL_CAP)) {
        if (kill.agentId === null) everyAgent('WHOLE_WORKSPACE', kill);
        else reached(kill.agentId, 'THIS_AGENT', kill);
    }
    for (const kill of platform.slice(0, KILL_CAP)) everyAgent('WHOLE_PLATFORM', kill);
    return { byAgent, truncated: own.length > KILL_CAP || platform.length > KILL_CAP };
}

function push<V>(map: Map<string, V[]>, key: string, value: V): void {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
}
