/**
 * What an agent proposed, in the session it was proposed in (Islestone module,
 * H7). The entry is written in the transaction that queues the proposal, so it
 * stands however the session goes on: a person stops the agent, or the item is
 * closed or reassigned, also by the agent's own write. An ended session takes no
 * entry, and a write that nobody decides is made only after this one
 * (`carryingOut` in `./agent-proposals.ts` refuses one without it).
 *
 * The session is the live one the work belongs to: for a run of ours the one that
 * waits on this run, whatever the proposal is about; for an agent with a key of
 * its own its session on the item the proposal is about, or on the one a new item
 * would stand beneath. Without one nothing is written and nothing fails, and an
 * agent with a key may still name the proposal itself (`./delegated-work.ts`).
 *
 * The text is the agent's word, untrusted: plain text, cut to an entry's length,
 * and withheld when it carries a secret, since everybody who sees the item reads
 * it. Whether the change is made at once is not known yet, so the entry does not
 * say; how the proposal stands is shown beside it.
 */
import { scanEgress } from '@/app-layer/ai/guard/egress-scanner';
import { DelegateRepository, type DelegateSessionRow } from '@/app-layer/repositories/pm/DelegateRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { ProposalQueued } from '@/lib/modules/agent-proposal-types';
import type { ProposalSubject } from '@/lib/modules/pm/agent-proposals';
import { runPmPartOfTransaction } from '@/lib/pm/db-context';
import { cutText } from '@/lib/pm/delegate/run-text';
import { DELEGATE_LIMITS, isLiveDelegateStatus, PROPOSAL_SAID } from '@/lib/pm/delegate/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { inItsWork, itemOf } from './delegate-automatic';

export const carriesSecret = (text: string) => scanEgress(text).verdict !== 'clean';

/** The agent's own reason, or `otherwise` where it gave none or one that carries a secret. */
export function reasonShown(rationale: string | null, otherwise: string): string {
    const clean = sanitizePlainText(rationale).trim();
    return clean === '' || carriesSecret(clean) ? otherwise : cutText(clean, DELEGATE_LIMITS.entryText);
}

/** The live session a proposal belongs to, or null. */
async function sessionOf(db: PrismaTx, ctx: RequestContext, subject: ProposalSubject, { by, runSubjectId }: ProposalQueued): Promise<DelegateSessionRow | null> {
    const workItemId = itemOf(subject);
    const session = runSubjectId !== null ? await DelegateRepository.byId(db, ctx, runSubjectId) : workItemId !== null ? await DelegateRepository.liveOfItem(db, ctx, workItemId) : null;
    return session && isLiveDelegateStatus(session.status) && inItsWork(session, by) ? session : null;
}

/** Name a proposal in its session as it is queued, in the Platform's transaction. Answers what is left for after the commit. */
export function nameQueuedProposal(db: PrismaTx, ctx: RequestContext, subject: ProposalSubject, at: ProposalQueued): Promise<() => Promise<void>> {
    return runPmPartOfTransaction(db, ctx, async () => {
        const session = await sessionOf(db, ctx, subject, at);
        if (session) await DelegateRepository.nameProposal(db, ctx, session, { proposalId: at.proposalId, text: reasonShown(at.rationale, PROPOSAL_SAID.proposed) }, new Date());
    });
}
