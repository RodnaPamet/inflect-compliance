/**
 * What the assistant tells the person about the proposals a turn made.
 *
 * Moved out of `usecases/assistant.ts`, which calls both exports: the sentence
 * for the turn and the list of proposals with each one's verdict. Both read
 * only the funnel's outcomes, never the model's own words.
 */
import { sanitizePlainText } from '@/lib/security/sanitize';
import { proposalKindNoun } from '@/lib/agentic/proposal-labels';
import { moduleProposalActionOfTool } from '@/lib/modules/agent-proposals';
import type { ProposalOutcome } from '@/app-layer/ai/assistant/tools';
import type { AnswerProposal } from '@/app-layer/ai/assistant/stream-events';
import type { SaidSentence } from '@/app-layer/ai/assistant/sentences';

/**
 * The user-facing sentence for one proposed item.
 *
 * A proposal the agentic output guard QUARANTINES never enters the review
 * queue, so telling the asker it is "queued for review" would be false — and
 * false in the direction that matters: they would wait for an approval that
 * cannot arrive, and nobody would look at the quarantine. See
 * `ai/guard/proposal-guard.ts`.
 */
function proposalMessage(withheld: boolean, { noun, named }: ProposedWhat, title: string): SaidSentence {
    const values = { ...named, title };
    const name = title || 'Untitled';
    if (withheld) {
        return {
            text:
                `I could not queue the ${noun} "${name}": its text was withheld by the ` +
                `content guard, which refuses material that reads as an instruction rather ` +
                `than as a record. Nothing was created. Rephrase it, or ask an administrator ` +
                `to review the quarantined item.`,
            sentence: { code: 'PROPOSAL_WITHHELD', values },
        };
    }
    const article = /^[aeiou]/i.test(noun) ? 'an' : 'a';
    return {
        text: `I've queued ${article} ${noun} "${name}" as a proposal for review — nothing is created until a reviewer approves it.`,
        sentence: { code: 'PROPOSAL_QUEUED', values },
    };
}

/**
 * The user-facing sentence for a turn that proposed something (#3882).
 *
 * ═══ COMPOSED, NEVER RELAYED ═══
 *
 * The model's own sentence is not used. The funnel's result tells the truth
 * and the system prompt instructs the model to repeat it, but an instruction
 * is not an enforcement: the model could paraphrase, and the paraphrase that
 * matters is "queued for review" about something that was quarantined. Then
 * the asker waits for an approval that cannot arrive and nobody looks at the
 * quarantine — false in the direction that costs most.
 *
 * So the verdict here comes only from WHICH ID ARRAY the funnel put an id in.
 * The title is quoted from the item, exactly as the deterministic keyword path
 * always did, and sanitised the same way.
 *
 * Every branch returns its code beside its English text (Islestone module
 * 6.4a), chosen in the same place, so the sheet's wording in the person's
 * language cannot state another verdict than the text does.
 */
export function proposalOutcomeMessage(outcomes: readonly ProposalOutcome[]): SaidSentence {
    const queued = outcomes.flatMap((o) => o.queued);
    const quarantined = outcomes.flatMap((o) => o.quarantined);
    const unreadable = outcomes.some((o) => o.unreadable === true);
    const proposed = proposedWhat(outcomes);
    const { noun } = proposed;

    // An unreadable result is reported as unknown, never as "nothing was
    // created". A row may exist, and claiming otherwise is the one sentence
    // that cannot be walked back.
    if (unreadable) {
        return {
            text:
                `I submitted the ${noun} but could not read back what happened to it. ` +
                `Check the agent-proposals review queue before trying again — it may ` +
                `already be there, and asking twice would queue it twice.`,
            sentence: { code: 'PROPOSAL_UNREADABLE' },
        };
    }

    // ONE item, which is the overwhelmingly common case.
    if (queued.length + quarantined.length === 1) {
        const title = sanitizePlainText(outcomes.flatMap((o) => o.titles)[0] ?? '').slice(0, 200);
        return proposalMessage(quarantined.length === 1, proposed, title);
    }

    if (queued.length === 0) {
        return {
            text:
                `I could not queue ${quarantined.length} ${noun}(s): the content guard ` +
                `withheld them, which it does for material that reads as an instruction ` +
                `rather than as a record. Nothing was created and nothing is awaiting ` +
                `review. Rephrase, or ask an administrator to look at the quarantined items.`,
            sentence: { code: 'PROPOSALS_WITHHELD', values: { count: quarantined.length } },
        };
    }
    if (quarantined.length === 0) {
        return {
            text:
                `I've queued ${queued.length} ${noun}(s) as proposals for review — ` +
                `nothing is created until a reviewer approves them.`,
            sentence: { code: 'PROPOSALS_QUEUED', values: { count: queued.length } },
        };
    }
    // MIXED, and said as two facts rather than one summary. A single number
    // here is what let "3 proposed" stand for a batch that queued one.
    return {
        text:
            `I've queued ${queued.length} ${noun}(s) for review. ${quarantined.length} ` +
            `were withheld by the content guard and did NOT enter the queue — nothing ` +
            `was created for those, and no reviewer will see them.`,
        sentence: { code: 'PROPOSALS_MIXED', values: { queued: queued.length, withheld: quarantined.length } },
    };
}

/** What was proposed: the noun of the English text, and what the sheet finds the review queue's own label by. */
interface ProposedWhat {
    readonly noun: string;
    readonly named: { readonly kind: string; readonly module?: string; readonly action?: string };
}

/**
 * Read from the funnel's own `kind`; for a module's proposal, whose kind says
 * only that it is one, from the action its propose tool queues.
 */
function proposedWhat(outcomes: readonly ProposalOutcome[]): ProposedWhat {
    const known = new Map<string, ProposedWhat>();
    for (const o of outcomes) {
        if (o.kind === 'unknown') continue;
        const action = o.kind === 'MODULE' ? moduleProposalActionOfTool(o.tool) : null;
        known.set(
            action ? o.tool : o.kind,
            action
                ? { noun: action.itemNoun, named: { kind: o.kind, module: action.module, action: action.action } }
                : // `proposalKindNoun` (#5053): `PROCESS_MAP` reads "process map", never "process_map".
                  { noun: proposalKindNoun(o.kind), named: { kind: o.kind } },
        );
    }
    // Several kinds in one turn, or none reported: a neutral noun rather than
    // a guessed one. Naming the wrong entity in a compliance record is worse
    // than naming none.
    return known.size === 1 ? [...known.values()][0]! : { noun: 'item', named: { kind: 'unknown' } };
}

/** Every proposal of the turn, each with its own verdict: the array the funnel put its id in, as for the sentence above. */
export function answerProposals(outcomes: readonly ProposalOutcome[]): AnswerProposal[] {
    return outcomes.flatMap((o) => {
        const owner = o.kind === 'MODULE' ? moduleProposalActionOfTool(o.tool)?.module : undefined;
        const as = (status: string) => (id: string) => ({ id, kind: o.kind, status, ...(owner === undefined ? {} : { module: owner }) });
        return [...o.queued.map(as('PENDING')), ...o.quarantined.map(as('QUARANTINED'))];
    });
}
