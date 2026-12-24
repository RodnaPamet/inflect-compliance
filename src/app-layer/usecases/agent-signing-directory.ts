/**
 * WHERE AN AGENT PUBLISHES ITS SIGNING KEYS — the ONLY writer of
 * `AgentSigningDirectory` (docs/ai-architecture/mastercard-agent-pay.md 2.4,
 * "Know Your Agent").
 *
 * A person records the agent's Web Bot Auth key directory; Inflect reads it when
 * it is recorded, when somebody asks ("Check now"), and once a day
 * (`usecases/agent-signing-directory-check.ts`), and keeps whether it was valid,
 * why not, and which key ids it held. What an answer means, and what it does to
 * the agent's finding, is decided in the pure `lib/agentic/signing-directory.ts`.
 *
 * ## Rules
 *
 *   * **The read is outside every transaction.** Another operator's server may
 *     take seconds to answer, so the URL is read from a committed row, the
 *     directory is fetched holding nothing, and the result is written in a
 *     second transaction.
 *   * **The write is conditional.** `recordSigningDirectoryReading` writes only
 *     while the row still names the URL that was read, and never over a read
 *     that started later. A directory changed or cleared meanwhile is left as it
 *     is.
 *   * **It is not an authority.** Nothing here grants, narrows or stops
 *     anything. An invalid directory on an agent that can spend is a finding.
 *   * **A finding closes on evidence.** A valid read of the recorded directory,
 *     or a person withdrawing the agent's last live envelope
 *     (`closeSigningDirectoryFindingAfterWithdrawalInTx`). Clearing or changing
 *     the URL holds it, as does an envelope that merely expires.
 *
 * Every writer of one agent's row or its finding takes the agent row FOR SHARE,
 * then the advisory lock below, so two reads never open two findings and a
 * withdrawal and a read never pass each other.
 *
 * Audit rows and the finding carry ids, the directory's origin and reason codes.
 */
import type { AgentSigningDirectory } from '@prisma/client';
import { z } from 'zod';

import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors/types';
import {
    planSigningDirectoryFinding,
    readingOf,
    SIGNING_DIRECTORY_FINDING_SEVERITY,
    SIGNING_DIRECTORY_FINDING_SOURCE_KIND,
    SIGNING_DIRECTORY_FINDING_TYPE,
    signingDirectoryFindingText,
    signingDirectoryRefOf,
    type SigningDirectoryFindingAction,
    type SigningDirectoryOutcome,
    type SigningDirectoryReading,
    type SigningDirectoryRefusal,
} from '@/lib/agentic/signing-directory';
import { liveSpendingAuthorityWhere } from '@/lib/agentic/spending-authority';
import { mayReadAgentInventory } from '@/lib/permissions';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { directoryUrlFrom, fetchKeyDirectory, type DirectoryUrl } from '@/lib/web-bot-auth/directory-reader';
import { assertCanRead } from '../policies/common';
import { assertAgentGovernanceWrite, meetsAgentGovernanceWrite } from '../policies/agent-governance.policies';
import { RegisteredAgentRepository } from '../repositories/RegisteredAgentRepository';
import { FindingRepository } from '../repositories/FindingRepository';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';

/** A refusal's `details`. The sentence stays at its throw, where the error dictionary finds it. */
const because = (reason: SigningDirectoryRefusal) => ({ reason });

const SetDirectorySchema = z.object({ directoryUrl: z.string().trim().min(1).max(512) }).strict();

function parseDirectory(input: unknown): DirectoryUrl {
    const parsed = SetDirectorySchema.safeParse(input);
    if (!parsed.success) throw new ValidationError('Invalid signing key directory', parsed.error.issues);
    const directory = directoryUrlFrom(parsed.data.directoryUrl);
    if (!directory) {
        throw new ValidationError(
            'Enter the https address of the site that publishes the keys, such as https://agent.example. ' +
                'Inflect reads the directory at its well-known path there, so the address takes no port, ' +
                'sign-in, other path or query.',
            because('DIRECTORY_URL_INVALID'),
        );
    }
    return directory;
}

/** Lock the agent row FOR SHARE, so retirement waits for this write. */
async function lockLiveAgent(db: PrismaTx, ctx: RequestContext, agentId: string) {
    const agent = await RegisteredAgentRepository.lockLifecycleStateForShare(db, ctx, agentId);
    if (!agent) throw new NotFoundError('Registered agent not found', because('AGENT_NOT_FOUND'));
    if (agent.status === 'RETIRED') {
        throw new ConflictError(
            'A retired agent signs nothing, so its signing key directory is not recorded, checked or cleared.',
            because('AGENT_RETIRED'),
        );
    }
    return agent;
}

/**
 * One writer at a time per agent, for the row AND its finding. Taken after the
 * agent row, and released at commit. Namespaced, so it shares no key with the
 * audit chain's own per-tenant lock.
 */
async function lockSigningDirectory(db: PrismaTx, ctx: RequestContext, agentId: string): Promise<void> {
    await db.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, `signing-directory:${ctx.tenantId}:${agentId}`);
}

/** The recorded directory, with the origin every page, finding and audit row names it by. */
type RecordedDirectory = AgentSigningDirectory & { readonly origin: string };

async function findRow(db: PrismaTx, ctx: RequestContext, agentId: string): Promise<RecordedDirectory | null> {
    const row = await db.agentSigningDirectory.findUnique({ where: { tenantId_agentId: { tenantId: ctx.tenantId, agentId } } });
    return row && { ...row, origin: new URL(row.directoryUrl).origin };
}

async function holdsSpendingAuthority(db: PrismaTx, ctx: RequestContext, agentId: string, now: Date): Promise<boolean> {
    const live = await db.agentSpendingAuthority.findFirst({
        where: { tenantId: ctx.tenantId, agentId, ...liveSpendingAuthorityWhere(now) },
        select: { id: true },
    });
    return live !== null;
}

// ─── What the page reads ──────────────────────────────────────────────

export interface SigningDirectoryView {
    origin: string;
    directoryUrl: string;
    setByUserId: string;
    setAt: string;
    /** `null` until the first read is recorded. */
    outcome: SigningDirectoryOutcome | null;
    httpStatus: number | null;
    lastCheckedAt: string | null;
    /** The last VALID read and the key ids it held. A later failure keeps both. */
    lastValidAt: string | null;
    keyIds: string[];
}

export interface SigningDirectoryState {
    agentId: string;
    /** `null` is "not recorded", which is no evidence either way. */
    directory: SigningDirectoryView | null;
    /** An envelope neither withdrawn nor expired: what makes a failure a finding. */
    holdsSpendingAuthority: boolean;
    /** Whether the writers below would take a set, a check or a clear from this viewer. */
    viewerMayWrite: boolean;
}

function toView(r: RecordedDirectory): SigningDirectoryView {
    return {
        origin: r.origin,
        directoryUrl: r.directoryUrl,
        setByUserId: r.setByUserId,
        setAt: r.setAt.toISOString(),
        // The CHECK `AgentSigningDirectory_outcome_known` holds the vocabulary.
        outcome: r.lastOutcome as SigningDirectoryOutcome | null,
        httpStatus: r.lastHttpStatus,
        lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null,
        lastValidAt: r.lastValidAt?.toISOString() ?? null,
        keyIds: r.keyIds,
    };
}

/** Read one agent's directory, under the register's read gate. Reads no network. */
export async function getAgentSigningDirectory(ctx: RequestContext, agentId: string): Promise<SigningDirectoryState> {
    assertCanRead(ctx);
    if (!mayReadAgentInventory(ctx.appPermissions?.admin)) {
        throw new ForbiddenError(
            'You do not have permission to view the agent register. It records which autonomous agents may act in this workspace.',
        );
    }
    return runInTenantContext(ctx, async (db) => {
        const agent = await db.registeredAgent.findFirst({
            where: { id: agentId, tenantId: ctx.tenantId, deletedAt: null },
            select: { status: true },
        });
        if (!agent) throw new NotFoundError('Registered agent not found', because('AGENT_NOT_FOUND'));
        const row = await findRow(db, ctx, agentId);
        return {
            agentId,
            directory: row ? toView(row) : null,
            holdsSpendingAuthority: await holdsSpendingAuthority(db, ctx, agentId, new Date()),
            viewerMayWrite: meetsAgentGovernanceWrite(ctx, 'agent_registry') && agent.status !== 'RETIRED',
        };
    });
}

// ─── What a person does ───────────────────────────────────────────────

/** Fetch with nothing held, then record. */
async function readAndRecord(ctx: RequestContext, agentId: string, directoryUrl: string): Promise<void> {
    const startedAt = new Date();
    const reading = readingOf(await fetchKeyDirectory(directoryUrl));
    await recordSigningDirectoryReading(ctx, { agentId, directoryUrl, startedAt, reading, dailyCheckOn: null });
}

/**
 * RECORD or CHANGE an agent's directory, and read it once. A changed URL starts
 * with no history: what the old directory held says nothing about the new one.
 * Its finding, if open, waits for a valid read of the new one. Saving the URL
 * already on record only reads it again.
 */
export async function setAgentSigningDirectory(ctx: RequestContext, agentId: string, input: unknown): Promise<SigningDirectoryState> {
    assertAgentGovernanceWrite(ctx, 'agent_registry');
    const directory = parseDirectory(input);
    await runInTenantContext(ctx, async (db) => {
        await lockLiveAgent(db, ctx, agentId);
        await lockSigningDirectory(db, ctx, agentId);
        const prior = await findRow(db, ctx, agentId);
        if (prior?.directoryUrl === directory.url) return;
        const recorded = { directoryUrl: directory.url, setByUserId: ctx.userId, setAt: new Date() };
        const row = prior
            ? await db.agentSigningDirectory.update({
                  where: { id: prior.id },
                  data: {
                      ...recorded,
                      lastCheckedAt: null,
                      lastOutcome: null,
                      lastHttpStatus: null,
                      lastValidAt: null,
                      keyIds: [],
                      failedDailyChecks: 0,
                      lastDailyCheckOn: null,
                  },
              })
            : await db.agentSigningDirectory.create({ data: { tenantId: ctx.tenantId, agentId, keyIds: [], ...recorded } });
        await logEvent(db, ctx, {
            action: 'AGENT_SIGNING_DIRECTORY_SET',
            entityType: 'AgentSigningDirectory',
            entityId: row.id,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'AgentSigningDirectory',
                operation: prior ? 'update' : 'create',
                before: prior ? { origin: prior.origin } : undefined,
                after: { agentId: row.agentId, origin: directory.origin },
            },
        });
    });
    await readAndRecord(ctx, agentId, directory.url);
    return getAgentSigningDirectory(ctx, agentId);
}

/** CHECK NOW: read the recorded directory once, because a person asked. */
export async function checkAgentSigningDirectory(ctx: RequestContext, agentId: string): Promise<SigningDirectoryState> {
    assertAgentGovernanceWrite(ctx, 'agent_registry');
    const directoryUrl = await runInTenantContext(ctx, async (db) => {
        await lockLiveAgent(db, ctx, agentId);
        const row = await findRow(db, ctx, agentId);
        if (!row) throw new NotFoundError('No signing key directory is recorded for this agent.', because('DIRECTORY_NOT_RECORDED'));
        return row.directoryUrl;
    });
    await readAndRecord(ctx, agentId, directoryUrl);
    return getAgentSigningDirectory(ctx, agentId);
}

/**
 * CLEAR an agent's directory: the register goes back to "not recorded". An open
 * finding stays open, because removing the record repairs nothing.
 */
export async function clearAgentSigningDirectory(ctx: RequestContext, agentId: string): Promise<SigningDirectoryState> {
    assertAgentGovernanceWrite(ctx, 'agent_registry');
    await runInTenantContext(ctx, async (db) => {
        await lockLiveAgent(db, ctx, agentId);
        await lockSigningDirectory(db, ctx, agentId);
        const prior = await findRow(db, ctx, agentId);
        if (!prior) throw new NotFoundError('No signing key directory is recorded for this agent.', because('DIRECTORY_NOT_RECORDED'));
        await db.agentSigningDirectory.delete({ where: { id: prior.id } });
        await logEvent(db, ctx, {
            action: 'AGENT_SIGNING_DIRECTORY_CLEARED',
            entityType: 'AgentSigningDirectory',
            entityId: prior.id,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'AgentSigningDirectory',
                operation: 'delete',
                before: { agentId: prior.agentId, origin: prior.origin },
            },
        });
    });
    return getAgentSigningDirectory(ctx, agentId);
}

// ─── Recording what a read found ──────────────────────────────────────

export interface SigningDirectoryReadingToRecord {
    readonly agentId: string;
    /** The URL that was READ. The row must still name it. */
    readonly directoryUrl: string;
    readonly startedAt: Date;
    readonly reading: SigningDirectoryReading;
    /** The UTC day of a DAILY check, or `null` for a read a person asked for. */
    readonly dailyCheckOn: Date | null;
}

export type SigningDirectoryRecordResult =
    | { readonly recorded: true; readonly findingAction: SigningDirectoryFindingAction }
    /** The URL was changed or cleared, a later read was recorded first, or the agent was retired. Nothing was written. */
    | { readonly recorded: false };

/**
 * Record one read and reconcile the agent's finding, in one transaction. No
 * permission check of its own: its callers are the two acts above, which hold
 * the register key, and the daily check, which is the system's.
 */
export async function recordSigningDirectoryReading(
    ctx: RequestContext,
    read: SigningDirectoryReadingToRecord,
): Promise<SigningDirectoryRecordResult> {
    const { agentId, reading, startedAt } = read;
    return runInTenantContext(ctx, async (db) => {
        const agent = await RegisteredAgentRepository.lockLifecycleStateForShare(db, ctx, agentId);
        if (!agent || agent.status === 'RETIRED') return { recorded: false };
        await lockSigningDirectory(db, ctx, agentId);
        const row = await findRow(db, ctx, agentId);
        if (!row) return { recorded: false };

        const valid = reading.outcome === 'VALID';
        // A job delivered twice on one day is one daily check.
        const counts = read.dailyCheckOn !== null && row.lastDailyCheckOn?.getTime() !== read.dailyCheckOn.getTime();
        const failedDailyChecks = valid ? 0 : row.failedDailyChecks + (counts ? 1 : 0);
        const written = await db.agentSigningDirectory.updateMany({
            where: {
                id: row.id,
                tenantId: ctx.tenantId,
                directoryUrl: read.directoryUrl,
                OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lte: startedAt } }],
            },
            data: {
                lastCheckedAt: startedAt,
                lastOutcome: reading.outcome,
                lastHttpStatus: reading.httpStatus,
                failedDailyChecks,
                ...(valid ? { lastValidAt: startedAt, keyIds: [...reading.keyIds] } : {}),
                ...(read.dailyCheckOn ? { lastDailyCheckOn: read.dailyCheckOn } : {}),
            },
        });
        if (written.count !== 1) return { recorded: false };

        const finding = await db.finding.findFirst({
            where: {
                tenantId: ctx.tenantId,
                sourceKind: SIGNING_DIRECTORY_FINDING_SOURCE_KIND,
                sourceRef: signingDirectoryRefOf(agentId),
                deletedAt: null,
            },
            select: { id: true, status: true },
        });
        const findingAction = planSigningDirectoryFinding({
            reading,
            failedDailyChecks,
            holdsSpendingAuthority: await holdsSpendingAuthority(db, ctx, agentId, startedAt),
            finding: !finding ? 'NONE' : finding.status === 'CLOSED' ? 'CLOSED' : 'OPEN',
        });
        const text = signingDirectoryFindingText({ agentName: agent.name, origin: row.origin, reading });
        let findingId = finding?.id ?? null;
        if (findingAction === 'OPEN') {
            const owner = await db.tenantMembership.findFirst({
                where: { tenantId: ctx.tenantId, userId: agent.ownerUserId, status: 'ACTIVE' },
                select: { userId: true },
            });
            const created = await FindingRepository.create(db, ctx, {
                severity: SIGNING_DIRECTORY_FINDING_SEVERITY,
                type: SIGNING_DIRECTORY_FINDING_TYPE,
                title: sanitizePlainText(text.title),
                description: sanitizePlainText(text.description),
                status: 'OPEN',
                sourceKind: SIGNING_DIRECTORY_FINDING_SOURCE_KIND,
                sourceRef: signingDirectoryRefOf(agentId),
                assigneeUserId: owner?.userId ?? null,
            });
            findingId = created.id;
        } else if (findingAction === 'REOPEN' && finding) {
            await db.finding.update({
                where: { id: finding.id },
                data: {
                    status: 'OPEN',
                    title: sanitizePlainText(text.title),
                    description: sanitizePlainText(text.description),
                    verificationNotes: sanitizePlainText('Reopened: the signing key directory cannot be used again'),
                },
            });
        } else if (findingAction === 'CLOSE' && finding) {
            await db.finding.update({
                where: { id: finding.id },
                data: {
                    status: 'CLOSED',
                    verifiedAt: startedAt,
                    verificationNotes: sanitizePlainText(
                        `Closed: ${row.origin} was read at ${startedAt.toISOString()} and is valid`,
                    ),
                },
            });
        }

        // Last: `logEvent` writes on its own connection, so a row written before
        // an effect that then threw would narrate a rollback.
        const wasValid = row.lastOutcome === null ? null : row.lastOutcome === 'VALID';
        if (wasValid !== valid) {
            await logEvent(db, ctx, {
                action: 'AGENT_SIGNING_DIRECTORY_VALIDITY_CHANGED',
                entityType: 'AgentSigningDirectory',
                entityId: row.id,
                detailsJson: {
                    category: 'status_change',
                    entityName: 'AgentSigningDirectory',
                    fromStatus: row.lastOutcome ?? 'NOT_CHECKED',
                    toStatus: reading.outcome,
                    after: {
                        agentId: row.agentId,
                        origin: row.origin,
                        httpStatus: reading.httpStatus,
                        keyCount: reading.keyIds.length,
                    },
                },
            });
        }
        if (findingId && (findingAction === 'OPEN' || findingAction === 'REOPEN' || findingAction === 'CLOSE')) {
            await auditFinding(db, ctx, { findingId, agentId, action: findingAction, reason: reading.outcome });
        }
        return { recorded: true, findingAction };
    });
}

/**
 * Inside a WITHDRAWAL's transaction, after the envelope moved: when a person has
 * withdrawn the agent's last live envelope, the finding about it ends too, as
 * the finding about unreviewed authority does. With another live envelope left
 * it stays open. Its callers are the two withdrawals in
 * `usecases/agent-spending-authority.ts`, which hold the agent row already.
 */
export async function closeSigningDirectoryFindingAfterWithdrawalInTx(
    db: PrismaTx,
    ctx: RequestContext,
    agentId: string,
    now: Date,
): Promise<void> {
    await lockSigningDirectory(db, ctx, agentId);
    const finding = await db.finding.findFirst({
        where: {
            tenantId: ctx.tenantId,
            sourceKind: SIGNING_DIRECTORY_FINDING_SOURCE_KIND,
            sourceRef: signingDirectoryRefOf(agentId),
            status: { not: 'CLOSED' },
            deletedAt: null,
        },
        select: { id: true },
    });
    if (!finding || (await holdsSpendingAuthority(db, ctx, agentId, now))) return;
    await db.finding.update({
        where: { id: finding.id },
        data: {
            status: 'CLOSED',
            verifiedAt: now,
            verificationNotes: sanitizePlainText("Closed: the agent's last spending authority was withdrawn"),
        },
    });
    await auditFinding(db, ctx, { findingId: finding.id, agentId, action: 'CLOSE', reason: 'SPENDING_AUTHORITY_WITHDRAWN' });
}

async function auditFinding(
    db: PrismaTx,
    ctx: RequestContext,
    f: { findingId: string; agentId: string; action: 'OPEN' | 'REOPEN' | 'CLOSE'; reason: string },
): Promise<void> {
    await logEvent(db, ctx, {
        action:
            f.action === 'OPEN'
                ? 'AGENT_SIGNING_DIRECTORY_FINDING_RAISED'
                : f.action === 'REOPEN'
                  ? 'AGENT_SIGNING_DIRECTORY_FINDING_REOPENED'
                  : 'AGENT_SIGNING_DIRECTORY_FINDING_CLOSED',
        entityType: 'Finding',
        entityId: f.findingId,
        detailsJson: {
            category: 'status_change',
            entityName: 'Finding',
            fromStatus: f.action === 'OPEN' ? undefined : f.action === 'REOPEN' ? 'CLOSED' : 'OPEN',
            toStatus: f.action === 'CLOSE' ? 'CLOSED' : 'OPEN',
            reason: f.reason,
            after: { agentId: f.agentId },
        },
    });
}
