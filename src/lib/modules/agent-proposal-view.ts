/**
 * A module agent's proposal as a module's page shows it beside its own record
 * (Islestone module 6.3e; U25).
 *
 * The proposal is the Platform's: its row, its window, its signatures and what
 * became of it. A module that shows one asks `usecases/module-agent-proposals.ts`
 * and gets this; `components/agentic/ModuleProposalReview.tsx` renders it.
 *
 * Client-safe and pure: types and closed lists.
 */
import type { ProposalDiff } from '@/lib/agentic/proposal-diff-status';

/**
 * Where a proposal stands, for whoever reads the module's page.
 *
 *   - WAITING: a person may decide it.
 *   - APPROVED, REJECTED: a person did.
 *   - EXPIRED: its window closed with nobody deciding.
 *   - HELD_BACK: the output guard keeps it from everybody.
 *   - AUTOMATIC: it was made at once, and nobody reviewed it.
 */
export const MODULE_PROPOSAL_STATES = ['WAITING', 'APPROVED', 'REJECTED', 'EXPIRED', 'HELD_BACK', 'AUTOMATIC'] as const;
export type ModuleProposalState = (typeof MODULE_PROPOSAL_STATES)[number];

/**
 * Why what a waiting proposal says is not shown here. The review queue shows it
 * to whoever may open that.
 *
 *   - PERSONAL_DATA: the run behind it read somebody's own data outside the module.
 *   - SECRET: it seems to carry a secret or a credential.
 *   - NOT_SEEN: it is about a record this reader does not see.
 */
export type ModuleProposalWithheld = 'PERSONAL_DATA' | 'SECRET' | 'NOT_SEEN';

/** What deciding a waiting proposal takes, and what its reviewer reads first. */
export interface ModuleProposalReview {
    /** What approving it would do; null exactly when it is `withheld`. */
    readonly diff: ProposalDiff | null;
    readonly withheld: ModuleProposalWithheld | null;
    /** The output guard marked it. It is decided in the review queue, which says why. */
    readonly flagged: boolean;
    readonly approvalsRecorded: number;
    /** `null` for a row from before the requirement was kept with it. */
    readonly approvalsRequired: number | null;
    /** The reader's own approval is among those recorded, so the next one is somebody else's. */
    readonly signedByReader: boolean;
    /** Whether the reader holds what approving it asks: the queue's write, and the key the change itself takes. */
    readonly mayApprove: boolean;
    /** Whether the reader may turn it down, which only withdraws it: the workspace's write. */
    readonly mayReject: boolean;
    readonly expiresAt: Date | null;
}

export interface ModuleProposalView {
    readonly id: string;
    readonly sourceModule: string;
    readonly moduleAction: string;
    readonly state: ModuleProposalState;
    /** The person who approved or rejected it, and when. */
    readonly decidedByUserId: string | null;
    readonly decidedAt: Date | null;
    /** For AUTOMATIC alone: whom it was made as, who decided nothing. */
    readonly madeForUserId: string | null;
    /** Null for one that waits no longer, and for those past the number one page shows. */
    readonly review: ModuleProposalReview | null;
}

export type ModuleProposalDecision = 'approve' | 'reject';
