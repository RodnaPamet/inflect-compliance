/**
 * THE EVIDENCE PROPOSAL KIND (agent code execution, Step 5;
 * `docs/agent-code-execution-design.md`, "Step 5 — The run page").
 *
 * A person on a run's page asks for one of its code files to become Evidence.
 * That is a proposal, never a write: `proposeRunCodeEvidence`
 * (`agent-run-code.ts`) queues it, and approving it runs the ordinary evidence
 * upload (`uploadEvidenceFile`: the malware scan, the deployment's type and
 * size allowlist, the known-infected hash, the control-link rule) AS THE
 * APPROVER. Owner decisions of 2026-12-20: a proposal kind of its own, and the
 * person who asked approves only under the workspace's compose rule
 * (`assertNotComposer`, a second approver by default).
 *
 * Everything that can refuse runs BEFORE the signature and the claim
 * (`prepareEvidenceApproval`, `assertMayApproveEvidenceProposal`), so a refusal
 * leaves the row PENDING: a claimed proposal is never handed back.
 *
 * @module app-layer/usecases/evidence-proposal
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db/rls-middleware';
import { badRequest, forbidden } from '@/lib/errors/types';
import { assertPermission } from '@/lib/security/assert-permission';
import { isAllowedMime, isAllowedSize } from '@/lib/storage';
import { mimeTypeOfName } from '@/lib/agentic/code-execution/code-file-kind';
import { readProposedEvidence, type ProposedEvidence } from '@/lib/agentic/code-execution/proposed-evidence';
import { EVIDENCE_PROPOSALS_IMPLEMENTED } from '@/lib/agentic/proposal-kind-rollout';
import { uploadEvidenceFile } from '@/app-layer/usecases/evidence';

import type { RequestContext } from '../types';

/** `details.reason` of each refusal this kind adds. */
export const EVIDENCE_PROPOSALS_NOT_AVAILABLE = 'EVIDENCE_PROPOSALS_NOT_AVAILABLE';
export const EVIDENCE_PROPOSAL_NOT_EDITABLE = 'EVIDENCE_PROPOSAL_NOT_EDITABLE';
export const EVIDENCE_PROPOSAL_UNREADABLE = 'EVIDENCE_PROPOSAL_UNREADABLE';
export const EVIDENCE_PROPOSAL_FILE_CHANGED = 'EVIDENCE_PROPOSAL_FILE_CHANGED';
export const EVIDENCE_PROPOSAL_FILE_NOT_STORABLE = 'EVIDENCE_PROPOSAL_FILE_NOT_STORABLE';
export const EVIDENCE_PROPOSAL_CONTROL_NOT_FOUND = 'EVIDENCE_PROPOSAL_CONTROL_NOT_FOUND';
export const EVIDENCE_PROPOSAL_COMPOSED_BY_A_PERSON = 'EVIDENCE_PROPOSAL_COMPOSED_BY_A_PERSON';
export const EVIDENCE_APPROVER_NEEDS_EVIDENCE_UPLOAD = 'EVIDENCE_APPROVER_NEEDS_EVIDENCE_UPLOAD';
export const EVIDENCE_APPROVER_NEEDS_RUN_READ = 'EVIDENCE_APPROVER_NEEDS_RUN_READ';

/** The brake's refusal, for the proposing and the approving side alike. */
export function assertEvidenceProposalsAvailable(attempted: 'propose' | 'approve'): void {
    if (EVIDENCE_PROPOSALS_IMPLEMENTED) return;
    throw badRequest(
        attempted === 'propose'
            ? 'EVIDENCE_PROPOSALS_NOT_AVAILABLE: this release reads evidence proposals but does not accept them'
            : 'EVIDENCE_PROPOSALS_NOT_AVAILABLE: this release reads evidence proposals but cannot approve them',
        { reason: EVIDENCE_PROPOSALS_NOT_AVAILABLE },
    );
}

/**
 * An EVIDENCE proposal is composed by a PERSON, on the run page. No propose
 * tool queues the kind; this refuses one that names no composer, or arrives on
 * an API key or as an agent, whatever path it took.
 */
export function assertEvidenceProposalComposedByAPerson(
    ctx: RequestContext,
    composedByUserId: string | null | undefined,
): void {
    if (
        !composedByUserId ||
        composedByUserId !== ctx.userId ||
        ctx.apiKeyId ||
        ctx.agentId ||
        (ctx.actorType !== undefined && ctx.actorType !== 'USER')
    ) {
        throw forbidden('An evidence file is asked for by a person, on the run’s page.', {
            reason: EVIDENCE_PROPOSAL_COMPOSED_BY_A_PERSON,
        });
    }
}

/** The file type the deployment would store, or a refusal naming why not. */
export function assertEvidenceFileStorable(fileName: string, byteSize: number): string {
    const type = mimeTypeOfName(fileName);
    if (!isAllowedMime(type) || !isAllowedSize(byteSize)) {
        throw badRequest('This file cannot be stored as evidence in this workspace: its type or size is not allowed.', {
            reason: EVIDENCE_PROPOSAL_FILE_NOT_STORABLE,
            type,
        });
    }
    return type;
}

/** Every named control exists in the tenant and is not deleted. */
export async function assertEvidenceControlsExist(
    db: PrismaTx,
    tenantId: string,
    controlIds: readonly string[],
): Promise<void> {
    if (controlIds.length === 0) return;
    const unique = [...new Set(controlIds)];
    const found = await db.control.findMany({
        where: { id: { in: unique }, tenantId, deletedAt: null },
        select: { id: true },
        take: unique.length,
    });
    if (found.length !== unique.length) {
        throw badRequest('A control this evidence names does not exist in this workspace.', {
            reason: EVIDENCE_PROPOSAL_CONTROL_NOT_FOUND,
        });
    }
}

/** What approval uploads: the stored payload, and the bytes it names, re-read and checked. */
export interface PreparedEvidence {
    readonly payload: ProposedEvidence;
    readonly content: Buffer;
    readonly mimeType: string;
}

/**
 * Re-read an EVIDENCE proposal for approval, BEFORE the signature and the
 * claim. Refuses edits (the approver approves the file the reviewer was shown,
 * or rejects and asks again), a payload this release cannot read, a file that
 * is gone or is no longer the bytes the proposal names, a type or size the
 * deployment would refuse, and a control that no longer exists.
 */
export async function prepareEvidenceApproval(
    ctx: RequestContext,
    input: { readonly payloadJson: string; readonly hasEdits: boolean },
): Promise<PreparedEvidence> {
    if (input.hasEdits) {
        throw badRequest('An evidence file is approved exactly as proposed. To change it, reject it and ask again.', {
            reason: EVIDENCE_PROPOSAL_NOT_EDITABLE,
        });
    }
    const payload = readProposedEvidence(input.payloadJson);
    if (!payload) {
        throw badRequest('This release cannot read that evidence proposal.', { reason: EVIDENCE_PROPOSAL_UNREADABLE });
    }
    const mimeType = assertEvidenceFileStorable(payload.fileName, payload.byteSize);
    const row = await runInTenantContext(ctx, async (db) => {
        await assertEvidenceControlsExist(db, ctx.tenantId, payload.controlIds);
        return db.agentRunCodeArtefact.findFirst({
            where: { id: payload.artefactId, runId: payload.runId, tenantId: ctx.tenantId },
            select: { codeFileName: true, codeFileContent: true, sha256: true, byteSize: true },
        });
    });
    if (!row || row.sha256 !== payload.sha256 || row.codeFileName !== payload.fileName || row.byteSize !== payload.byteSize) {
        throw badRequest('The file this proposal names is gone or has changed since it was asked for.', {
            reason: EVIDENCE_PROPOSAL_FILE_CHANGED,
        });
    }
    return { payload, content: Buffer.from(row.codeFileContent, 'base64'), mimeType };
}

/**
 * The approver uploads the file as themselves, so they need `evidence.upload`
 * (the approve table's key), and they must be able to open the file they
 * approve, which lives on the run page: `admin.view` or the inventory view
 * key. Each refusal is one audited `AUTHZ_DENIED` row, before the signature
 * and the claim.
 */
export async function assertMayApproveEvidenceProposal(ctx: RequestContext, proposalId: string): Promise<void> {
    const meta = { method: 'POST', path: `/api/t/:slug/agent-proposals/${proposalId}/approve` };
    try {
        await assertPermission(ctx, 'evidence.upload', meta);
    } catch (err) {
        if ((err as { status?: unknown } | null)?.status === 403) {
            throw forbidden('Approving this file uploads it as evidence as you, so it needs permission to upload evidence.', {
                reason: EVIDENCE_APPROVER_NEEDS_EVIDENCE_UPLOAD,
            });
        }
        throw err;
    }
    try {
        await assertPermission(ctx, { keys: ['admin.view', 'admin.agent_registry_view'], mode: 'any' }, meta);
    } catch (err) {
        if ((err as { status?: unknown } | null)?.status === 403) {
            throw forbidden('Approving this file needs you to be able to open it, on the agent run it came from.', {
                reason: EVIDENCE_APPROVER_NEEDS_RUN_READ,
            });
        }
        throw err;
    }
}

/** Upload the prepared file as Evidence, as the approver. Returns the Evidence id. */
export async function applyApprovedEvidence(ctx: RequestContext, prepared: PreparedEvidence): Promise<string> {
    const { payload } = prepared;
    const file = new File([new Uint8Array(prepared.content)], payload.fileName, { type: prepared.mimeType });
    const evidence = await uploadEvidenceFile(ctx, file, {
        title: payload.title,
        description: payload.description,
        controlIds: payload.controlIds.length > 0 ? payload.controlIds : null,
    });
    return evidence.id;
}
