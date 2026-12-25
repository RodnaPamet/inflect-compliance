/**
 * A stored plan of a project and the review of it as the server hands it to a
 * screen (Islestone module 7.1a), for the rendered tests: two milestones, three
 * levels, links, a warning, and texts in both languages. The fields are the
 * action's own, so a text the flat list leaves out is missing here too.
 */
import type { ProposalDiff } from '@/lib/agentic/proposal-diff-status';
import { moduleProposalAction } from '@/lib/modules/agent-proposals';
import { PlanStored, type PlanItem, type PlanProposal } from '@/lib/pm/plan/types';

export const LONG_WORD = 'Преработване_на_формата_за_вход_без_нито_едно_място_за_пренасяне'.repeat(2);
/** Markup in an agent's text is text. */
export const MARKUP = '<img src=x onerror="alert(1)"> **bold**';

const item = (title: string, startDate: string, dueDate: string, over: Partial<PlanItem> = {}): PlanItem => ({
    title,
    description: null,
    type: { id: 't1', name: 'Task' },
    labels: [],
    estimate: null,
    days: 2,
    startDate,
    dueDate,
    parent: null,
    milestone: null,
    waitsFor: [],
    ...over,
});

export function planOf(over: Partial<PlanProposal> = {}): PlanProposal {
    return PlanStored.parse({
        title: 'Пускане на портала',
        project: { id: 'p1', name: 'Portal' },
        startDate: '2027-03-01',
        finishDate: '2027-03-11',
        wishedStart: null,
        wishedFinish: '2027-03-09',
        milestones: [
            { name: 'Beta', existingId: 'm1', dueDate: '2027-03-02' },
            { name: 'Launch', existingId: null, dueDate: '2027-03-09' },
        ],
        items: [
            item('Build the portal', '2027-03-01', '2027-03-05', { days: null, milestone: 0, description: `Sign in,\nand one list. ${MARKUP}` }),
            item('Проектиране', '2027-03-01', '2027-03-02', { parent: 0, milestone: 0, estimate: 90, labels: [{ id: 'l1', name: 'Design' }] }),
            item('Develop', '2027-03-04', '2027-03-05', { days: null, parent: 0, milestone: 0, waitsFor: [1] }),
            item('Sign in', '2027-03-04', '2027-03-05', { parent: 2, milestone: 0, estimate: 300 }),
            item('Tell customers', '2027-03-08', '2027-03-09', { milestone: 1, waitsFor: [0, 1] }),
            item(LONG_WORD, '2027-03-11', '2027-03-11', { days: 1, type: { id: 't2', name: 'Bug' } }),
        ],
        estimateUnit: 'HOURS',
        assumptions: ['Дизайнът е готов.'],
        openQuestions: ['Who signs it off?'],
        reliedOn: [{ id: 'w1', key: 'ENG-1', title: 'Sketch' }],
        warnings: [
            { code: 'AFTER_WISHED_FINISH', date: '2027-03-09', items: [5], milestone: null },
            { code: 'AFTER_MILESTONE_DUE', date: '2027-03-02', items: [3], milestone: 0 },
        ],
        ...over,
    });
}

export function planDiff(plan: PlanProposal, over: Partial<ProposalDiff> = {}): ProposalDiff {
    const fields = moduleProposalAction('PM', 'plan')!.reviewFields(plan).filter((line) => line.value !== null);
    return {
        status: 'CREATE',
        fields: fields.map((line) => ({ field: line.field, before: null, after: line.value, changed: true, baseHasField: true })),
        baseDigest: null,
        comparedFieldCount: 0,
        modulePreview: { module: 'PM', action: 'plan', payload: plan },
        ...over,
    };
}
