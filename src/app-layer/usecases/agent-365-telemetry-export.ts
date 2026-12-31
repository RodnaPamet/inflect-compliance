/**
 * Send queued agent runs to Microsoft Agent 365 observability (Step 3b of
 * docs/microsoft-agent-365-integration-design.md, #6338).
 *
 * Step 3a's trigger queues a PENDING `Agent365TelemetryExport` when a run of
 * an agent with an ACTIVE Agent 365 identity ends while the owner's opt-in is
 * on. This sweep, run every two minutes by `agent-365-telemetry-export`, takes
 * a bounded batch of due rows and, for each:
 *
 *   1. CLAIMS it: a conditional update that moves `nextAttemptAt` forward by a
 *      lease and counts the attempt, so two workers never send one run twice.
 *   2. RE-CHECKS what queued it: the opt-in still on and the identity still
 *      ACTIVE, or the row is CANCELLED. Nothing leaves on a decision the owner
 *      has since reversed.
 *   3. Gets the agent identity's own token (two hops through the blueprint),
 *      and reads the tenant's eligibility.
 *   4. BUILDS the spans from stored rows only ("send what's kept", owner
 *      decision 2026-12-13): the run's input and summary, each model call's
 *      decision row, each tool call's arguments. Prompts and tool results are
 *      not retained, so they go as placeholders naming their digest. Every text
 *      passes the egress scan first; one it holds back goes as a placeholder.
 *      A run that read a person's own data (`services/personal-run-text.ts`)
 *      sends no text at all: every one goes as a placeholder saying so.
 *   5. POSTs them and settles the row from the service's per-sink answer.
 *
 * Outcomes, each a status and an Inflect code (`outcomeReason`):
 *   SENT          a sink routed the spans and none rejected them.
 *   REJECTED      the service or a sink rejected them (no retry).
 *   REFUSED       the token or the service refused us: a credential, a
 *                 permission (`MISSING_OTELWRITE_ROLE`) (no retry).
 *   NOT_ELIGIBLE  the tenant is not eligible, or no sink routed them.
 *   FAILED        a transient failure that outlasted every attempt.
 *   CANCELLED     the opt-in was turned off or the identity is gone.
 * A transient failure (429, 5xx, a network error) is retried with back-off
 * until `MAX_ATTEMPTS`.
 *
 * Every write of a row is conditional on `status = 'PENDING'`, so a turn-off
 * that cancels it while it is in flight wins.
 *
 * @module app-layer/usecases/agent-365-telemetry-export
 */
import { createHash } from 'node:crypto';

import { env } from '@/env';
import type { RequestContext } from '../types';
import { buildSystemContext } from '../context-system';
import { runInGlobalContext, runInTenantContext } from '@/lib/db-context';
import { guardEgress } from '../ai/guard';
import { logger } from '@/lib/observability/logger';
import { recordAgent365TelemetryExport } from '@/lib/observability/integration-metrics';
import {
    buildRunExport,
    type ExportContent,
    type RunExportFacts,
} from '@/lib/agentic/agent365-otlp';
import {
    postAgentTraces,
    readObservabilityEligibility,
    requestAgentObservabilityToken,
    type TransientFailure,
} from '../integrations/providers/microsoft-agent-365/observability';
import { runsWithPersonalData } from '../services/personal-run-text';
import { isAboutClosed, RUN_ABOUT } from './module-record-visibility';
import { readAgent365Connection, resolveOwnerSponsor, type WithDb } from './agent-entra-identity';

/** Rows taken per sweep. The next sweep carries on. */
export const EXPORT_SWEEP_BATCH = 50;
/** Attempts before a transient failure settles FAILED. */
export const MAX_ATTEMPTS = 6;
/** The wait after each failed attempt; the last value repeats. */
export const BACKOFF_MS: readonly number[] = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 4 * 60 * 60_000];
/** How long a claim holds a row before another sweep may take it. */
export const CLAIM_LEASE_MS = 10 * 60_000;
/** Most model calls and tool calls read for one run; one more is read to know. */
export const MAX_CALLS_READ = 500;

export type ExportStatus = 'SENT' | 'REJECTED' | 'REFUSED' | 'NOT_ELIGIBLE' | 'FAILED' | 'CANCELLED';
export type SweepOutcome = ExportStatus | 'RETRYING' | 'SKIPPED';

export interface Agent365ExportSweepResult {
    due: number;
    sent: number;
    retrying: number;
    settledOther: number;
}

export interface Agent365ExportSweepOptions {
    tenantId?: string;
    now?: Date;
}

export async function exportDueAgent365Telemetry(opts: Agent365ExportSweepOptions = {}): Promise<Agent365ExportSweepResult> {
    const now = opts.now ?? new Date();
    const due = await runInGlobalContext((db) =>
        db.agent365TelemetryExport.findMany({
            where: { status: 'PENDING', nextAttemptAt: { lte: now }, ...(opts.tenantId ? { tenantId: opts.tenantId } : {}) },
            orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }],
            take: EXPORT_SWEEP_BATCH,
            select: { id: true, tenantId: true, tenant: { select: { slug: true } } },
        }),
    );
    const tally = { sent: 0, retrying: 0, settledOther: 0 };
    for (const row of due) {
        const sys = buildSystemContext({
            tenantId: row.tenantId,
            tenantSlug: row.tenant.slug,
            job: 'agent-365-telemetry-export',
            discriminator: row.id,
        });
        let outcome: SweepOutcome;
        try {
            outcome = await exportOne(sys, row.id, now);
        } catch (err) {
            logger.warn('agent365 telemetry: an export threw', {
                component: 'agent365-telemetry',
                tenantId: row.tenantId,
                exportId: row.id,
                error: err instanceof Error ? err.message : 'non-Error thrown',
            });
            outcome = await retryOrFail(sys, row.id, now, 'ERROR');
        }
        if (outcome === 'SENT') tally.sent++;
        else if (outcome === 'RETRYING') tally.retrying++;
        else if (outcome !== 'SKIPPED') tally.settledOther++;
    }
    return { due: due.length, ...tally };
}

async function exportOne(sys: RequestContext, exportId: string, now: Date): Promise<SweepOutcome> {
    // 1. The claim.
    const claimed = await runInTenantContext(sys, (db) =>
        db.agent365TelemetryExport.updateMany({
            where: { id: exportId, tenantId: sys.tenantId, status: 'PENDING', nextAttemptAt: { lte: now } },
            data: { attempts: { increment: 1 }, nextAttemptAt: new Date(now.getTime() + CLAIM_LEASE_MS) },
        }),
    );
    if (claimed.count === 0) return 'SKIPPED';

    // 2. What queued it, read again.
    const row = await runInTenantContext(sys, (db) =>
        db.agent365TelemetryExport.findFirst({
            where: { id: exportId, tenantId: sys.tenantId },
            select: {
                runId: true,
                identity: {
                    select: {
                        state: true,
                        connectionId: true,
                        entraTenantId: true,
                        blueprintAppId: true,
                        entraAppId: true,
                        sponsorObjectId: true,
                        registeredAgent: { select: { id: true, name: true } },
                    },
                },
            },
        }),
    );
    if (!row) return 'SKIPPED';
    const optIn = await runInTenantContext(sys, (db) =>
        db.tenantSecuritySettings.findUnique({ where: { tenantId: sys.tenantId }, select: { agent365TelemetryEnabled: true } }),
    );
    if (!optIn?.agent365TelemetryEnabled) return settle(sys, exportId, now, 'CANCELLED', 'TELEMETRY_DISABLED');
    const identity = row.identity;
    if (identity.state !== 'ACTIVE' || !identity.entraAppId || !identity.sponsorObjectId) {
        return settle(sys, exportId, now, 'CANCELLED', 'IDENTITY_NOT_ACTIVE');
    }

    const withDb: WithDb = (fn) => runInTenantContext(sys, fn);
    const conn = await readAgent365Connection(withDb, sys.tenantId, { connectionId: identity.connectionId });
    if (!conn.ok) return retryOrFail(sys, exportId, now, `CONNECTION_${conn.reason}`);

    // 3. The agent identity's token, and eligibility.
    const issued = await requestAgentObservabilityToken({
        entraTenantId: conn.connection.entraTenantId,
        blueprintAppId: conn.connection.blueprintAppId,
        clientSecret: conn.connection.clientSecret,
        agentAppId: identity.entraAppId,
    });
    if (!issued.ok) {
        return 'transient' in issued
            ? retryOrFail(sys, exportId, now, issued.transient)
            : settle(sys, exportId, now, 'REFUSED', issued.refusal);
    }
    const eligibility = await readObservabilityEligibility(issued.token, conn.connection.entraTenantId);
    if (!eligibility.ok) {
        return 'transient' in eligibility
            ? retryOrFail(sys, exportId, now, eligibility.transient)
            : settle(sys, exportId, now, 'REFUSED', eligibility.refusal);
    }
    if (!eligibility.enabled) return settle(sys, exportId, now, 'NOT_ELIGIBLE', 'TENANT_NOT_ELIGIBLE');

    // 4. The spans, from stored rows.
    const facts = await readRunFacts(sys, row.runId, {
        entraTenantId: conn.connection.entraTenantId,
        blueprintAppId: conn.connection.blueprintAppId,
        agentAppId: identity.entraAppId,
        sponsorObjectId: identity.sponsorObjectId,
        agent: identity.registeredAgent,
    });
    if (!facts) return settle(sys, exportId, now, 'CANCELLED', 'RUN_NOT_FOUND');
    const requests = buildRunExport(facts);
    const spanCount = requests.reduce((n, r) => n + r.spanCount, 0);

    // 5. Send, in order; the first answer that is not SENT settles the row.
    let routed = 0;
    let correlationId: string | null = null;
    for (const request of requests) {
        const result = await postAgentTraces({
            token: issued.token,
            entraTenantId: conn.connection.entraTenantId,
            agentAppId: identity.entraAppId,
            body: request.body,
            spanCount: request.spanCount,
        });
        if (result.kind === 'TRANSIENT') return retryOrFail(sys, exportId, now, result.reason, { spanCount });
        if (result.kind === 'REFUSED') return settle(sys, exportId, now, 'REFUSED', result.reason, { spanCount });
        correlationId = result.correlationId ?? correlationId;
        if (result.kind === 'REJECTED') return settle(sys, exportId, now, 'REJECTED', result.reason, { spanCount, correlationId });
        if (result.kind === 'NOT_ROUTED') return settle(sys, exportId, now, 'NOT_ELIGIBLE', result.reason, { spanCount, correlationId });
        routed += result.routedSpanCount;
    }
    return settle(sys, exportId, now, 'SENT', null, { spanCount, routedSpanCount: routed, correlationId });
}

/** The run's facts, every text scanned. Null when the run is gone. */
async function readRunFacts(
    sys: RequestContext,
    runId: string,
    who: {
        entraTenantId: string;
        blueprintAppId: string;
        agentAppId: string;
        sponsorObjectId: string;
        agent: { id: string; name: string };
    },
): Promise<RunExportFacts | null> {
    const read = await runInTenantContext(sys, async (db) => {
        const run = await db.workflowRun.findFirst({
            where: { id: runId, tenantId: sys.tenantId },
            select: {
                id: true,
                workflowKey: true,
                status: true,
                startedAt: true,
                completedAt: true,
                updatedAt: true,
                startedByUserId: true,
                contextJson: true,
                summary: true,
                ...RUN_ABOUT,
            },
        });
        if (!run) return null;
        const decisions = await db.aiDecisionLog.findMany({
            where: { tenantId: sys.tenantId, sessionRef: runId },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: MAX_CALLS_READ + 1,
            select: {
                id: true,
                createdAt: true,
                latencyMs: true,
                model: true,
                provider: true,
                tokensIn: true,
                tokensOut: true,
                inputDigest: true,
                outputSummary: true,
                feature: true,
            },
        });
        const tools = await db.workflowStep.findMany({
            where: { tenantId: sys.tenantId, runId, kind: 'TOOL_CALL' },
            orderBy: { seq: 'asc' },
            take: MAX_CALLS_READ + 1,
            select: { id: true, seq: true, at: true, toolCalled: true, inputJson: true, status: true },
        });
        // Microsoft's readers are not the person the run acted for.
        const personal = (await runsWithPersonalData(db, sys.tenantId, [runId])).has(runId);
        return { run, decisions, tools, personal };
    });
    if (!read) return null;
    const { run } = read;
    // Nor are they the people of a private project, whatever the run read of it.
    const personal = read.personal || (await isAboutClosed(sys, run));
    // Model-call rows only: the external-tool disclosure rows share the run's
    // `sessionRef` and are not model calls.
    const decisions = read.decisions.filter((d) => d.feature.startsWith('agentic-run:'));
    const truncated = read.decisions.length > MAX_CALLS_READ || read.tools.length > MAX_CALLS_READ;

    let user: RunExportFacts['user'] = { id: who.sponsorObjectId, isPerson: false };
    if (run.startedByUserId) {
        const starter = await resolveOwnerSponsor((fn) => runInTenantContext(sys, fn), sys.tenantId, run.startedByUserId, who.entraTenantId);
        if (starter.ok) user = { id: starter.sponsorObjectId, isPerson: true };
    }

    const scan = async (text: string, label: string): Promise<ExportContent> =>
        personal
            ? { kind: 'WITHHELD', reason: 'PERSONAL_DATA', digest: null }
            : scannedContent(sys, text, `${runId}:${label}`);
    const traceId = sha256(`agent365-trace:${run.id}`).slice(0, 32);
    const endMs = (run.completedAt ?? run.updatedAt).getTime();

    const chats: RunExportFacts['chats'][number][] = [];
    for (const [n, d] of decisions.slice(0, MAX_CALLS_READ).entries()) {
        const end = d.createdAt.getTime();
        chats.push({
            spanId: sha256(`agent365-span:${d.id}`).slice(0, 16),
            startMs: end - (d.latencyMs ?? 0),
            endMs: end,
            model: d.model,
            provider: d.provider,
            tokensIn: d.tokensIn,
            tokensOut: d.tokensOut,
            // The request is hashed and never stored (Art 12): its digest is what is kept.
            input: { kind: 'WITHHELD', reason: 'NOT_RETAINED', digest: d.inputDigest },
            output: d.outputSummary
                ? await scan(d.outputSummary, `chat-${n}`)
                : { kind: 'WITHHELD', reason: 'NOT_RECORDED', digest: null },
        });
    }
    const toolSpans: RunExportFacts['tools'][number][] = [];
    for (const t of read.tools.slice(0, MAX_CALLS_READ)) {
        const at = t.at.getTime();
        toolSpans.push({
            spanId: sha256(`agent365-span:${t.id}`).slice(0, 16),
            startMs: at,
            endMs: at,
            name: t.toolCalled ?? 'unknown',
            callId: t.id,
            failed: t.status === 'FAILED',
            arguments: t.inputJson ? await scan(t.inputJson, `tool-${t.seq}`) : { kind: 'WITHHELD', reason: 'NOT_RECORDED', digest: null },
            // A tool's result is tenant content and is not stored on the step.
            result: { kind: 'WITHHELD', reason: 'NOT_RETAINED', digest: null },
        });
    }

    return {
        traceId,
        entraTenantId: who.entraTenantId,
        agent: { inflectAgentId: who.agent.id, name: who.agent.name, agentAppId: who.agentAppId, blueprintAppId: who.blueprintAppId },
        user,
        serverAddress: serverAddress(),
        run: {
            id: run.id,
            workflowKey: run.workflowKey,
            status: run.status,
            startMs: run.startedAt.getTime(),
            endMs,
            input: run.contextJson ? await scan(run.contextJson, 'input') : { kind: 'WITHHELD', reason: 'NOT_RECORDED', digest: null },
            output: run.summary ? await scan(run.summary, 'summary') : { kind: 'WITHHELD', reason: 'NOT_RECORDED', digest: null },
            truncated,
        },
        chats,
        tools: toolSpans,
    };
}

/** The text, or a placeholder when the egress scan does not pass it clean. */
async function scannedContent(sys: RequestContext, text: string | null, label: string): Promise<ExportContent> {
    if (!text) return { kind: 'WITHHELD', reason: 'NOT_RECORDED', digest: null };
    const outcome = await guardEgress(sys, text, { source: `agent365-export:${label}` });
    if (outcome.blocked || outcome.reviewRequired) return { kind: 'WITHHELD', reason: 'SECRET_SCAN', digest: sha256(text) };
    return { kind: 'TEXT', text };
}

function serverAddress(): string {
    for (const url of [env.APP_URL, env.NEXTAUTH_URL]) {
        if (!url) continue;
        try {
            return new URL(url).host;
        } catch {
            // next
        }
    }
    return 'inflect';
}

function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

async function settle(
    sys: RequestContext,
    exportId: string,
    now: Date,
    status: ExportStatus,
    reason: string | null,
    counts: { spanCount?: number; routedSpanCount?: number; correlationId?: string | null } = {},
): Promise<SweepOutcome> {
    const done = await runInTenantContext(sys, (db) =>
        db.agent365TelemetryExport.updateMany({
            where: { id: exportId, tenantId: sys.tenantId, status: 'PENDING' },
            data: {
                status,
                outcomeReason: reason,
                settledAt: now,
                ...(counts.spanCount !== undefined ? { spanCount: counts.spanCount } : {}),
                ...(counts.routedSpanCount !== undefined ? { routedSpanCount: counts.routedSpanCount } : {}),
                ...(counts.correlationId ? { correlationId: counts.correlationId } : {}),
            },
        }),
    );
    // A turn-off cancelled it while it was in flight: that settlement stands.
    if (done.count === 0) return 'SKIPPED';
    recordAgent365TelemetryExport({ outcome: status.toLowerCase(), reason: reason ?? 'NONE' });
    return status;
}

async function retryOrFail(
    sys: RequestContext,
    exportId: string,
    now: Date,
    reason: TransientFailure | string,
    counts: { spanCount?: number } = {},
): Promise<SweepOutcome> {
    const row = await runInTenantContext(sys, (db) =>
        db.agent365TelemetryExport.findFirst({
            where: { id: exportId, tenantId: sys.tenantId, status: 'PENDING' },
            select: { attempts: true },
        }),
    );
    if (!row) return 'SKIPPED';
    if (row.attempts >= MAX_ATTEMPTS) return settle(sys, exportId, now, 'FAILED', reason, counts);
    const wait = BACKOFF_MS[Math.min(row.attempts - 1, BACKOFF_MS.length - 1)] ?? BACKOFF_MS[0];
    const moved = await runInTenantContext(sys, (db) =>
        db.agent365TelemetryExport.updateMany({
            where: { id: exportId, tenantId: sys.tenantId, status: 'PENDING' },
            data: { nextAttemptAt: new Date(now.getTime() + wait), outcomeReason: reason },
        }),
    );
    if (moved.count === 0) return 'SKIPPED';
    recordAgent365TelemetryExport({ outcome: 'retrying', reason });
    return 'RETRYING';
}
