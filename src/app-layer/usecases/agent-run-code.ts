/**
 * A RUN'S CODE, READ (agent code execution, Step 5,
 * `docs/agent-code-execution-design.md`, "Step 5 — The run page").
 *
 * The files a run's `run_code` calls left in `/work/out` are stored encrypted
 * (`AgentRunCodeArtefact`, written only by
 * `app-layer/integrations/code-execution-artefacts.ts`). This module reads
 * them for the run page and the file route, under the run page's own gate:
 * `admin.view` or the inventory view key (`mayReadAgentActivity`), the gate
 * the run's steps are read under. A program is written over what the run's
 * tools returned, so the files of a run that read a person's own data are that
 * person's, exactly as its steps are (`services/personal-run-text.ts`). A run
 * or a file in another tenant reads as absent: RLS binds every read to the
 * caller's tenant.
 *
 * @module app-layer/usecases/agent-run-code
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { forbidden, notFound } from '@/lib/errors/types';
import { mayReadAgentActivity } from '@/lib/agent-inventory-read';
import { inlineImageType, mimeTypeOfName, namesInlineImage } from '@/lib/agentic/code-execution/code-file-kind';
import { NO_POLICY_CARD } from '@/lib/agentic/policy-card';
import type { RunCodeFileSummary } from '@/lib/agentic/code-execution/code-step-view';
import {
    PROPOSED_EVIDENCE_DESCRIPTION_MAX,
    PROPOSED_EVIDENCE_TITLE_MAX,
    type ProposedEvidence,
} from '@/lib/agentic/code-execution/proposed-evidence';
import type { PrismaTx } from '@/lib/db-context';
import { runsWithheldFrom } from '@/app-layer/services/personal-run-text';
import { hiddenRunsAmong, isRunHidden, RUN_ABOUT } from '@/app-layer/usecases/module-record-visibility';
import { createAgentProposal, type ProposalResult } from '@/app-layer/usecases/agent-proposals';
import {
    assertEvidenceControlsExist,
    assertEvidenceFileStorable,
    assertEvidenceProposalComposedByAPerson,
    assertEvidenceProposalsAvailable,
} from '@/app-layer/usecases/evidence-proposal';

/** How many of a run's files the page lists: the artefact store's own read cap. */
export const RUN_CODE_FILES_LIST_CAP = 500;

export type { RunCodeFileSummary } from '@/lib/agentic/code-execution/code-step-view';

/** One file's bytes, and how the route may serve them. */
export interface RunCodeFileContent {
    readonly name: string;
    readonly content: Buffer;
    readonly sha256: string;
    /** The verified inline type, or null: served as a download. */
    readonly inlineType: ReturnType<typeof inlineImageType>;
    /** The type the name claims, for an evidence upload. */
    readonly claimedType: string;
}

function assertMayReadRunCode(ctx: RequestContext): void {
    if (!mayReadAgentActivity(ctx.appPermissions?.admin)) {
        throw forbidden('Reading a run’s code needs the agent activity view.');
    }
}

async function assertRunFilesShownTo(db: PrismaTx, ctx: RequestContext, runId: string): Promise<void> {
    // The file of a run that is hidden from them is as absent as the run.
    if ((await hiddenRunsAmong(db, ctx, [runId])).size > 0) throw notFound('File not found');
    if ((await runsWithheldFrom(db, ctx, [runId])).has(runId)) {
        throw forbidden('This run’s files may repeat a person’s own records, so only the person it ran for can see them.', {
            reason: 'RUN_TEXT_WITHHELD',
        });
    }
}

/** A run's files, oldest first, without their bytes. A run in another tenant is a 404. */
export async function listRunCodeFiles(ctx: RequestContext, runId: string): Promise<RunCodeFileSummary[]> {
    assertMayReadRunCode(ctx);
    return runInTenantContext(ctx, async (db) => {
        const run = await db.workflowRun.findFirst({ where: { id: runId, tenantId: ctx.tenantId }, select: { id: true, ...RUN_ABOUT } });
        if (!run || (await isRunHidden(db, ctx, run))) throw notFound('Run not found');
        await assertRunFilesShownTo(db, ctx, runId);
        const rows = await db.agentRunCodeArtefact.findMany({
            where: { tenantId: ctx.tenantId, runId },
            orderBy: { createdAt: 'asc' },
            take: RUN_CODE_FILES_LIST_CAP,
            select: { id: true, stepSeq: true, codeFileName: true, byteSize: true, sha256: true },
        });
        return rows.map((r) => ({
            artefactId: r.id,
            stepSeq: r.stepSeq,
            name: r.codeFileName,
            size: r.byteSize,
            sha256: r.sha256,
            display: namesInlineImage(r.codeFileName) ? 'IMAGE' : 'DOWNLOAD',
        }));
    });
}

/** One file's bytes. A file of another run, or of another tenant, is a 404. */
export async function readRunCodeFile(ctx: RequestContext, runId: string, artefactId: string): Promise<RunCodeFileContent> {
    assertMayReadRunCode(ctx);
    const row = await runInTenantContext(ctx, async (db) => {
        const file = await db.agentRunCodeArtefact.findFirst({
            where: { id: artefactId, runId, tenantId: ctx.tenantId },
            select: { codeFileName: true, codeFileContent: true, sha256: true },
        });
        // Asked after the read, so a file that is not there stays a 404.
        if (file) await assertRunFilesShownTo(db, ctx, runId);
        return file;
    });
    if (!row) throw notFound('File not found');
    const content = Buffer.from(row.codeFileContent, 'base64');
    return {
        name: row.codeFileName,
        content,
        sha256: row.sha256,
        inlineType: inlineImageType(row.codeFileName, content),
        claimedType: mimeTypeOfName(row.codeFileName),
    };
}

/** What the person asking supplies; the file itself is named by the route. */
export interface RunCodeEvidenceRequest {
    readonly title?: string | null;
    readonly description?: string | null;
    readonly controlIds?: readonly string[];
}

/**
 * ASK FOR ONE OF A RUN'S CODE FILES TO BECOME EVIDENCE (Step 5). Queues an
 * EVIDENCE proposal a person approves; writes NO Evidence.
 *
 * A person only (never an API key, an agent or a job), who can read the run;
 * a file of this run; a type and size the deployment would store; controls
 * that exist in this workspace. The proposal records who asked
 * (`composedByUserId`), so the workspace's compose rule decides whether they
 * may also approve it (a second approver by default). Refused by name while
 * the kind's brake is on (`EVIDENCE_PROPOSALS_NOT_AVAILABLE`).
 */
export async function proposeRunCodeEvidence(
    ctx: RequestContext,
    runId: string,
    artefactId: string,
    request: RunCodeEvidenceRequest,
): Promise<ProposalResult> {
    assertEvidenceProposalsAvailable('propose');
    assertEvidenceProposalComposedByAPerson(ctx, ctx.userId);
    assertMayReadRunCode(ctx);
    const controlIds = [...new Set(request.controlIds ?? [])];
    const row = await runInTenantContext(ctx, async (db) => {
        await assertEvidenceControlsExist(db, ctx.tenantId, controlIds);
        const file = await db.agentRunCodeArtefact.findFirst({
            where: { id: artefactId, runId, tenantId: ctx.tenantId },
            select: { codeFileName: true, byteSize: true, sha256: true },
        });
        if (file) await assertRunFilesShownTo(db, ctx, runId);
        return file;
    });
    if (!row) throw notFound('File not found');
    assertEvidenceFileStorable(row.codeFileName, row.byteSize);
    const title = (request.title ?? '').trim() || row.codeFileName;
    const description = (request.description ?? '').trim() || null;
    const payload: ProposedEvidence = {
        runId,
        artefactId,
        fileName: row.codeFileName,
        byteSize: row.byteSize,
        sha256: row.sha256,
        title: title.slice(0, PROPOSED_EVIDENCE_TITLE_MAX),
        description: description === null ? null : description.slice(0, PROPOSED_EVIDENCE_DESCRIPTION_MAX),
        controlIds,
    };
    return createAgentProposal(ctx, {
        kind: 'EVIDENCE',
        operation: 'CREATE',
        payload,
        // NO AGENT, so NO CARD: a person asked, on the run page.
        policyCardVersion: NO_POLICY_CARD,
        rationale: null,
        proposedBySessionRef: `run-code-file:${runId}:${artefactId}`,
        // WHO asked, so the compose rule can refuse them as approver.
        composedByUserId: ctx.userId,
    });
}
