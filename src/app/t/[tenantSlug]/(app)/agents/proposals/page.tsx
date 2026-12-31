import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { oversightReadsFor, readAgentOversightSettings } from '@/app-layer/usecases/agent-oversight-settings';
import { listAgentProposals } from '@/app-layer/usecases/agent-proposals';
import { readProposalsRunsWaitOn } from '@/app-layer/usecases/workflow-run-deferral-views';
import { buildProposalDiffs } from '@/app-layer/usecases/agent-proposal-diff';
import {
    PROPOSAL_QUEUE_PAGE_SIZE,
    annotateProposalQueue,
} from '@/app-layer/usecases/agent-proposal-queue';
import { isProposalExpired } from '@/lib/agentic/proposal-expiry';
import { viewerMayApproveProposal } from '@/lib/agentic/proposal-approve-permission';
import {
    WORK_IQ_WRITE_APPROVAL_OUTCOMES,
    isWorkIqWriteProposal,
} from '@/app-layer/usecases/agent-365-work-iq-write-approval';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayReadAgentActivity, mayReadAgentInventory } from '@/lib/permissions';
import { viewerAgentMemoryAffordances } from '@/lib/agentic/viewer-agent-memory';

import { AgentProposalsClient, type ProposalRow } from './AgentProposalsClient';

/**
 * Agent proposals review queue (Epic MCP Phase 3). Lists the PENDING proposals
 * — from an external agent's MCP `propose_*` tools, from Inflect's own workflow
 * runs, from a person composing an external write, and the finding proposals an
 * internal auditor's dissent raises — for a human to approve (→ the real
 * usecase runs) or reject (→ nothing is written). This is the human-in-the-loop
 * gate: an agent never writes a record directly.
 */
export default async function AgentProposalsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    /**
     * OPTIONAL, though Next always supplies it: the page is also constructed
     * directly by its own tests, and a required prop would make the queue's
     * behaviour depend on a caller remembering to pass an empty object.
     */
    searchParams?: Promise<{ proposal?: string | string[]; workiqwrite?: string | string[] }>;
}) {
    const { tenantSlug } = await params;
    /*
        `?proposal=<id>` — the retrospective reviewer's way in (#5738).

        A sample audit names the approval it drew, and that approval is ACCEPTED
        or EDITED while this page's own read asks for PENDING. So a reviewer sent
        here to read what they are judging would find the one row they need
        missing — and a plain link could not fix it, because the list is bounded
        at a hundred with no cursor and an older approval sits past the cap.

        Reading that proposal BY ID is what makes the link always resolve. Only
        one, and only ever a reviewable status: `listAgentProposals` ANDs the id
        with its own vocabulary, so this cannot reach a quarantined or expired
        row.
    */
    const sp = (await searchParams) ?? {};
    const focusedProposalId = (Array.isArray(sp.proposal) ? sp.proposal[0] : sp.proposal) || null;
    // How a Work IQ approval sign-in ended (Step 5b4b); only a value on the
    // closed list is passed on, so the address cannot put text on the page.
    const workIqWriteRaw = Array.isArray(sp.workiqwrite) ? sp.workiqwrite[0] : sp.workiqwrite;
    const workIqWriteOutcome = (WORK_IQ_WRITE_APPROVAL_OUTCOMES as readonly string[]).includes(workIqWriteRaw ?? '')
        ? (workIqWriteRaw as string)
        : null;
    const ctx = await getTenantCtx({ tenantSlug });
    // Reached from the agents ViewsMenu. Server-side gate (before the data
    // load) so a refused reader never triggers the fetch.
    //
    // `admin.view`, which the move to /agents/proposals (#2437) kept, OR —
    // since #3710 — the read-only inventory view key (`mayReadAgentActivity`),
    // which AI_ADMIN and AUDITOR hold. The API routes behind this page take the
    // same two keys as `requirePermission`, so the API refuses whom the page
    // refuses; the view key widens it to read the queue and to nothing else. Approving or
    // rejecting still asserts the role-tier write (`canOperate` below, and
    // `approveAgentProposal`'s own `assertCanWrite`), which neither role holds:
    // approval commits a write to the domain the proposal changes.
    if (!mayReadAgentActivity(ctx.appPermissions.admin)) {
        const t = await getTranslations('agents');
        return (
            <ForbiddenPage
                title={t('proposals.accessTitle')}
                message={t('proposals.accessMessage')}
            />
        );
    }
    // ONE PAST THE PAGE, so truncation is a fact this page holds. The usecase's
    // own default is the same 100, and reading exactly that many cannot tell "a
    // hundred proposals" from "the first hundred of more" — which is how the
    // queue used to stop silently while the views-menu badge counted them all.
    const read = focusedProposalId
        ? await listAgentProposals(ctx, { ids: [focusedProposalId] })
        : await listAgentProposals(ctx, {
              status: 'PENDING',
              take: PROPOSAL_QUEUE_PAGE_SIZE + 1,
          });
    // A one-row read is never truncated, whatever the page size says.
    const truncated = !focusedProposalId && read.length > PROPOSAL_QUEUE_PAGE_SIZE;
    const proposals = read.slice(0, PROPOSAL_QUEUE_PAGE_SIZE);

    // The diff is computed HERE, on the server, against the target's state right
    // now — never in the browser from a payload, and never from a snapshot taken
    // when the proposal was queued. The reviewer is being asked what this will
    // do if they approve it now, and only a fresh read answers that question.
    // Batched: one query per kind, not one per proposal.
    const diffs = await buildProposalDiffs(ctx, proposals);
    // Signatures recorded and the key's prefix, one query each (see the module).
    const annotations = await annotateProposalQueue(ctx, proposals);

    // The window is judged HERE, against the server's clock, for the reason the
    // approve path reads the clock rather than the status: the nightly sweep
    // that stamps EXPIRED leaves a row PENDING for up to a day after its window
    // closed, and in that gap Approve and Reject can only be refused. Judged once
    // on the server, so the server render and the hydrated page agree.
    const now = new Date();

    // Whether the composer of a request may approve it is the tenant's switch
    // (#4905); while it is on, the composer's Approve can only be refused, so
    // it is not offered (#4970).
    const oversight = await readAgentOversightSettings(ctx);

    // WHICH OF THESE A RUN IS WAITING ON (Step 2f): a deferred tool call parks
    // its run until the proposal is decided here, so the reviewer is told the
    // decision continues work. One bounded read for the page.
    const runsWaitOn = await readProposalsRunsWaitOn(ctx, proposals.map((p) => p.id));

    const rows: ProposalRow[] = proposals.map((p) => ({
        id: p.id,
        kind: p.kind,
        // A MODULE proposal's module and action (P11.3c3), which name it.
        sourceModule: p.sourceModule,
        moduleAction: p.moduleAction,
        operation: p.operation,
        status: p.status,
        targetEntityId: p.targetEntityId,
        // `payloadJson` is deliberately NOT forwarded — see `ProposalRow.diff`.
        rationale: p.rationale,
        proposedViaKeyId: p.proposedViaKeyId,
        // The prefix the API Keys page shows, never a slice of the internal id.
        proposedViaKeyPrefix: annotations.get(p.id)?.proposedViaKeyPrefix ?? null,
        createdAt: p.createdAt.toISOString(),
        // The deadline, pinned at propose time, and whether it has passed. NULL
        // is "no deadline recorded" (a row from before the column), not expired.
        expiresAt: p.expiresAt ? p.expiresAt.toISOString() : null,
        windowClosed: isProposalExpired(p.expiresAt, now),
        // Read from the signature table, so a proposal holding one of its two
        // approvals says so after a reload as well as after the click.
        approvalsRecorded: annotations.get(p.id)?.approvalsRecorded ?? 0,
        signedByViewer: annotations.get(p.id)?.signedByViewer ?? false,
        madeForName: annotations.get(p.id)?.madeForName ?? null,
        composedByViewer:
            oversight.composeNeedsSecondApprover && p.composedByUserId !== null && p.composedByUserId === ctx.userId,
        // Whether the approve usecase would take this viewer's approval of this
        // kind and operation (#5053, #5369): a process map needs `processes.edit`,
        // a finding or a risk the key its create or edit route takes.
        viewerMayApprove: viewerMayApproveProposal(ctx, p.kind, p.operation, p),
        // A Work IQ write is approved on the approver's own Microsoft sign-in
        // (Agent 365 Step 5b4b), read from the stored payload here.
        approveSignsInWithMicrosoft: isWorkIqWriteProposal(p),
        // WHICH STEP OF WHICH RUN produced this. `listAgentProposals` has no
        // `select`, so both columns were already arriving here and were simply
        // dropped on the floor — the projection was the only thing between the
        // reviewer and the reasoning behind what they are approving.
        runId: p.runId,
        stepSeq: p.stepSeq,
        runWaits: runsWaitOn.has(p.id),
        // ─── The agentic output guard's verdict, forwarded ───────────────
        //
        // `guardAgentProposal` returns FLAGGED when a rule fired but nothing
        // was malicious, and `createAgentProposal` writes those rows
        // `status = 'PENDING'` — so they are listed here, beside the clean
        // ones, and until this projection carried the verdict they were
        // INDISTINGUISHABLE from them. The reviewer is the only control on a
        // FLAGGED proposal (quarantine is the terminal state, and it is
        // filtered out of this listing entirely), so a reviewer told nothing
        // is a control that is not there.
        //
        // `guardInputDigest` is forwarded for a reason that is not display:
        // `guardVerdict` is NOT NULL DEFAULT 'CLEAN', so a row written before
        // the guard existed reads CLEAN without ever having been scanned. The
        // digest is written only by a scan that actually ran, which is the one
        // fact that tells "found nothing" apart from "never looked" — see
        // `resolveProposalGuardState`.
        guardVerdict: p.guardVerdict,
        guardRuleIds: p.guardRuleIds,
        guardInputDigest: p.guardInputDigest,
        // Non-null by `buildProposalDiffs`' contract (an entry per input); the
        // fallback exists so a contract change cannot render a card with no diff
        // and an approve button beside it. PAYLOAD_UNREADABLE is not reviewable,
        // so the failure mode is a blocked approval, never a silent one.
        diff: diffs.get(p.id) ?? {
            status: 'PAYLOAD_UNREADABLE' as const,
            fields: [],
            baseDigest: null,
            comparedFieldCount: 0,
        },
    }));

    return (
        <AgentProposalsClient
            tenantSlug={tenantSlug}
            initialProposals={rows}
            truncated={truncated}
            // ROLE-TIER write: both approve and reject assert it, and this
            // page's `admin.view` gate does not imply it.
            canOperate={ctx.permissions.canWrite}
            // The views menu's other gates (#3710) — see the runs page.
            canCompose={ctx.appPermissions.admin.view}
            canInvestigate={ctx.appPermissions.admin.agent_registry}
            oversightReads={await oversightReadsFor(ctx)}
            canSetOrphanPass={Boolean(ctx.appPermissions?.admin?.tenant_lifecycle)}
            canReadMemories={(await viewerAgentMemoryAffordances(ctx, tenantSlug)).canRead}
            canReadReports={mayReadAgentInventory(ctx.appPermissions.admin)}
            workIqWriteOutcome={workIqWriteOutcome}
        />
    );
}
