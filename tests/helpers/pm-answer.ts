/**
 * A drafted answer as one reader is shown it, and the review of it as the server
 * hands it to a screen (Islestone module 7.8a), for the rendered tests: an item,
 * a comment, a page and a source the reader cannot see. The fields are the
 * action's own, so a text the flat list leaves out is missing here too.
 */
import type { ProposalDiff } from '@/lib/agentic/proposal-diff-status';
import { moduleProposalAction } from '@/lib/modules/agent-proposals';
import { AnswerShown, type AnswerShownTo } from '@/lib/pm/answer/types';

import { LONG_WORD, MARKUP } from './pm-plan';

export { LONG_WORD, MARKUP };

type Source = AnswerShownTo['sources'][number];
export const itemSource: Source = { stands: true, seen: { record: { type: 'WorkItem', id: 'w2', key: 'ENG-2', title: 'Refund rules' }, comment: false, line: `Paid within 14 days. ${MARKUP}` } };
export const commentSource: Source = { stands: true, seen: { record: { type: 'WorkItem', id: 'w3', key: 'ENG-3', title: LONG_WORD }, comment: true, line: 'По Великден банката бави с два дни.' } };
export const pageSource: Source = { stands: true, seen: { record: { type: 'Page', id: 'pg1', key: null, title: 'Наръчник на счетоводството' }, comment: false, line: LONG_WORD } };
export const unseenSource: Source = { stands: true, seen: null };

export function answerOf(over: Partial<AnswerShownTo> = {}): AnswerShownTo {
    return AnswerShown.parse({
        workItem: { id: 'w1', key: 'ENG-1', title: 'How long does a refund take?' },
        draft: `До 14 дни.\nOver Easter add two days. ${MARKUP}`,
        nowhere: [],
        question: 'OPEN',
        sources: [itemSource, commentSource, pageSource],
        ...over,
    });
}

export function answerDiff(answer: AnswerShownTo, over: Partial<ProposalDiff> = {}): ProposalDiff {
    return {
        status: 'CREATE',
        approvalNote: 'PM_answer',
        modulePreview: { module: 'PM', action: 'answer', payload: answer },
        fields: moduleProposalAction('PM', 'answer')!
            .reviewFields(answer)
            .flatMap(({ field, value }) => (value === null ? [] : [{ field, before: null, after: value, changed: true, baseHasField: true }])),
        baseDigest: null,
        comparedFieldCount: 0,
        ...over,
    };
}
