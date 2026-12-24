/**
 * THE DAILY CHECK of the signing key directories one tenant has recorded
 * (docs/ai-architecture/mastercard-agent-pay.md 2.4).
 *
 * Reads every directory recorded for an agent that is not retired, a few at a
 * time and holding no transaction, and hands each answer to
 * `recordSigningDirectoryReading`, which decides what it does to the agent's
 * finding. Nothing here writes a directory row or a finding of its own.
 *
 *   * **Once a day per directory.** A row already checked today is not read
 *     again, so a job delivered twice neither asks an operator's server twice
 *     nor counts one outage as two failed days.
 *   * **One read per address.** Several agents can publish on one site;
 *     `createDirectoryReads` reads it once and records the answer for each.
 *   * **Its own run is recorded** as one `IntegrationExecution` row. PASSED
 *     means every directory due was read and its answer recorded, whatever the
 *     answer was; NOT_APPLICABLE that none was due, never PASSED; ERROR that at
 *     least one could not be recorded, or the pass itself broke. One directory
 *     that cannot be recorded does not stop the others.
 *
 * @module usecases/agent-signing-directory-check
 */
import type { Prisma } from '@prisma/client';

import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { recordSigningDirectoryCheck } from '@/lib/observability/integration-metrics';
import { AGENTIC_PASS_PROVIDER } from '@/lib/agentic/owner-orphan';
import {
    readingOf,
    SIGNING_DIRECTORY_CHECK_AUTOMATION_KEY,
    type SigningDirectoryOutcome,
    type SigningDirectoryReading,
} from '@/lib/agentic/signing-directory';
import { fetchKeyDirectory } from '@/lib/web-bot-auth/directory-reader';
import { buildSystemContext } from '../context-system';
import { drainPages, DRAIN_PAGE_SIZE } from '../jobs/drain-pages';
import type { RequestContext } from '../types';
import { recordSigningDirectoryReading } from './agent-signing-directory';

/** Directories read at once: each read may take the reader's whole 5 seconds. */
const READS_AT_ONCE = 4;

interface DirectoryRead {
    readonly startedAt: Date;
    readonly reading: SigningDirectoryReading;
}
export type DirectoryReads = (directoryUrl: string) => Promise<DirectoryRead>;

/** One read per address for as long as the returned function lives: one sweep. */
export function createDirectoryReads(clock: () => Date): DirectoryReads {
    const reads = new Map<string, Promise<DirectoryRead>>();
    return (directoryUrl) => {
        const known = reads.get(directoryUrl);
        if (known) return known;
        const startedAt = clock();
        const read = fetchKeyDirectory(directoryUrl).then((result) => ({ startedAt, reading: readingOf(result) }));
        reads.set(directoryUrl, read);
        return read;
    };
}

export interface SigningDirectoryCheckResult {
    tenantId: string;
    status: 'PASSED' | 'NOT_APPLICABLE' | 'ERROR';
    /** Directories read and recorded. */
    checked: number;
    byOutcome: Partial<Record<SigningDirectoryOutcome, number>>;
    opened: number;
    reopened: number;
    closed: number;
    /** Read, and not recorded: the address changed or was cleared meanwhile. */
    superseded: number;
    /** Read, and could not be recorded. */
    failed: number;
    executionId: string | null;
}

/** The UTC day of a moment, as a `date` column holds it. */
const utcDay = (at: Date): Date => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : 'non-Error thrown').slice(0, 300);

/** Check one tenant's directories and record the pass. Never throws. */
export async function runSigningDirectoryCheck(input: {
    tenantId: string;
    jobRunId?: string;
    now?: Date;
    /** Shared by a sweep, so an address recorded in two workspaces is read once. */
    reads?: DirectoryReads;
}): Promise<SigningDirectoryCheckResult> {
    const now = input.now ?? new Date();
    const reads = input.reads ?? createDirectoryReads(() => input.now ?? new Date());
    const ctx = buildSystemContext({
        tenantId: input.tenantId,
        job: 'agent-signing-directory-check',
        ...(input.jobRunId ? { discriminator: input.jobRunId } : {}),
    });
    const result: SigningDirectoryCheckResult = {
        tenantId: input.tenantId,
        status: 'PASSED',
        checked: 0,
        byOutcome: {},
        opened: 0,
        reopened: 0,
        closed: 0,
        superseded: 0,
        failed: 0,
        executionId: null,
    };
    const failures: { agentId: string; error: string }[] = [];

    try {
        const today = utcDay(now);
        const due = await runInTenantContext(ctx, (db) =>
            drainPages((cursor) =>
                db.agentSigningDirectory.findMany({
                    where: {
                        tenantId: ctx.tenantId,
                        agent: { status: { not: 'RETIRED' }, deletedAt: null },
                        OR: [{ lastDailyCheckOn: null }, { lastDailyCheckOn: { lt: today } }],
                    },
                    select: { id: true, agentId: true, directoryUrl: true },
                    orderBy: { id: 'asc' },
                    take: DRAIN_PAGE_SIZE,
                    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
                }),
            ),
        );
        if (due.length === 0) result.status = 'NOT_APPLICABLE';

        for (let i = 0; i < due.length; i += READS_AT_ONCE) {
            await Promise.all(
                due.slice(i, i + READS_AT_ONCE).map(async (directory) => {
                    try {
                        const { startedAt, reading } = await reads(directory.directoryUrl);
                        const recorded = await recordSigningDirectoryReading(ctx, {
                            agentId: directory.agentId,
                            directoryUrl: directory.directoryUrl,
                            startedAt,
                            reading,
                            dailyCheckOn: today,
                        });
                        if (!recorded.recorded) {
                            result.superseded += 1;
                            return;
                        }
                        result.checked += 1;
                        result.byOutcome[reading.outcome] = (result.byOutcome[reading.outcome] ?? 0) + 1;
                        if (recorded.findingAction === 'OPEN') result.opened += 1;
                        if (recorded.findingAction === 'REOPEN') result.reopened += 1;
                        if (recorded.findingAction === 'CLOSE') result.closed += 1;
                    } catch (err) {
                        result.failed += 1;
                        failures.push({ agentId: directory.agentId, error: messageOf(err) });
                        logger.error('signing directory check could not record a directory', {
                            component: 'agent-signing-directory-check',
                            tenantId: ctx.tenantId,
                            agentId: directory.agentId,
                            errorMessage: err instanceof Error ? err.message : 'non-Error thrown',
                        });
                    }
                }),
            );
        }
        if (result.failed > 0) result.status = 'ERROR';
        result.executionId = await recordExecution(ctx, input.jobRunId, result, failures, null);
    } catch (err) {
        result.status = 'ERROR';
        logger.error('signing directory check threw', {
            component: 'agent-signing-directory-check',
            tenantId: ctx.tenantId,
            errorMessage: err instanceof Error ? err.message : 'non-Error thrown',
        });
        try {
            result.executionId = await recordExecution(ctx, input.jobRunId, result, failures, messageOf(err));
        } catch (writeErr) {
            logger.error('signing directory check threw and its record could not be written', {
                component: 'agent-signing-directory-check',
                tenantId: ctx.tenantId,
                errorMessage: writeErr instanceof Error ? writeErr.message : 'non-Error thrown',
            });
        }
    }

    logger.info('signing directory check complete', {
        component: 'agent-signing-directory-check',
        tenantId: ctx.tenantId,
        status: result.status,
        checked: result.checked,
        byOutcome: result.byOutcome,
        opened: result.opened,
        reopened: result.reopened,
        closed: result.closed,
        superseded: result.superseded,
        failed: result.failed,
    });
    recordSigningDirectoryCheck({
        outcome: result.status === 'ERROR' ? 'error' : result.status === 'NOT_APPLICABLE' ? 'nothing_due' : 'checked',
        byOutcome: result.byOutcome,
    });
    return result;
}

async function recordExecution(
    ctx: RequestContext,
    jobRunId: string | undefined,
    result: SigningDirectoryCheckResult,
    failures: readonly { agentId: string; error: string }[],
    broke: string | null,
): Promise<string> {
    const row = await runInTenantContext(ctx, (db) =>
        db.integrationExecution.create({
            data: {
                tenantId: ctx.tenantId,
                provider: AGENTIC_PASS_PROVIDER,
                automationKey: SIGNING_DIRECTORY_CHECK_AUTOMATION_KEY,
                status: result.status,
                triggeredBy: 'scheduled',
                jobRunId: jobRunId ?? null,
                completedAt: new Date(),
                resultJson: {
                    detail: broke
                        ? `The pass could not run to completion: ${broke}`
                        : result.status === 'NOT_APPLICABLE'
                          ? 'No signing key directory was due a check, so none was read. That is nothing measured, not a clean result.'
                          : null,
                    checked: result.checked,
                    byOutcome: result.byOutcome,
                    findings: { opened: result.opened, reopened: result.reopened, closed: result.closed },
                    superseded: result.superseded,
                    failed: failures.slice(0, 20),
                } as Prisma.InputJsonValue,
            },
            select: { id: true },
        }),
    );
    return row.id;
}
