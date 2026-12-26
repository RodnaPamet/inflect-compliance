/**
 * What a request in the queue could become (Islestone module 7.2b): the project,
 * type, labels and priority an AI model would accept it with, each chosen from
 * the workspace's own and with one sentence of why. It fills the "Accept"
 * dialog; a person changes it and accepts. Its text and its evaluation set are
 * in `../skills/pm-request-triage/`.
 *
 * The keys are those of the accept itself: whoever may not do it is not told
 * what a model would do.
 */
import { LABELS_SUGGESTED, SUGGESTION_PARTS, suggestionFaults } from '@/app-layer/domain/pm/intake-suggestion';
import type { ModuleQuestion } from '@/lib/modules/question-types';

export const REQUEST_TRIAGE: ModuleQuestion<{ requestId: string }> = {
    name: 'pm-request-triage',
    keys: ['pm_projects.view', 'pm_intake.view', 'pm_intake.triage', 'pm_work_items.create'],
    parts: SUGGESTION_PARTS,
    // One project, one type, one priority and the labels. A longer request, or one with a very long form, is refused.
    limits: { facts: 300, claims: 3 + LABELS_SUGGESTED, claimChars: 240 },
    facts: async (ctx, { requestId }) => (await import('@/app-layer/usecases/pm/intake-suggestion')).readSuggestionFacts(ctx, requestId),
    check: suggestionFaults,
};
