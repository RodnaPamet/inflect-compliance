/**
 * Marking an answer as a pure plan (Islestone module A10c; Islestone's owner
 * decisions 114 and 115), and what the Question preset says of itself.
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { planAnswerMark } from '@/app-layer/domain/pm/work-item-answer';
import { allowedRequirements, type FieldSetEntry } from '@/lib/pm/work-items/field-sets';
import { QUESTION_TYPE_PRESET, typeShowsAnswer } from '@/lib/pm/work-items/question-preset';

const state = (id: string, category: WorkflowStateCategory, over: { teamId?: string; archivedAt?: Date | null } = {}) => ({ id, teamId: 't-1', name: id, category, archivedAt: null, ...over });
const STATES = [state('todo', 'UNSTARTED'), state('old-done', 'DONE', { archivedAt: new Date(0) }), state('done', 'DONE'), state('released', 'DONE'), state('cancelled', 'CANCELLED')];
const open = { teamId: 't-1', stateCategory: 'STARTED' as const };

describe('planAnswerMark', () => {
    it("moves an open item to the team's first live Done state", () => {
        expect(planAnswerMark(open, STATES)).toEqual({ kind: 'move', to: STATES[2] });
        expect(planAnswerMark(open, STATES, null)).toEqual({ kind: 'move', to: STATES[2] });
    });

    it('moves it to the Done state chosen', () => {
        expect(planAnswerMark(open, STATES, 'released')).toEqual({ kind: 'move', to: STATES[3] });
    });

    it.each(['cancelled', 'old-done', 'nowhere'])('refuses %s as the choice: not a live Done state of the team', (id) => {
        expect(planAnswerMark(open, STATES, id)).toEqual({ kind: 'refused', reason: 'NOT_A_DONE_STATE' });
    });

    it("refuses another team's Done state, and a team with none", () => {
        const elsewhere = [state('todo', 'UNSTARTED'), state('theirs', 'DONE', { teamId: 't-2' })];
        expect(planAnswerMark(open, elsewhere, 'theirs')).toEqual({ kind: 'refused', reason: 'NOT_A_DONE_STATE' });
        expect(planAnswerMark(open, elsewhere)).toEqual({ kind: 'refused', reason: 'NO_DONE_STATE' });
    });

    it.each(['DONE', 'CANCELLED'] as const)('leaves a %s item where it is, whatever was chosen', (stateCategory) => {
        expect(planAnswerMark({ teamId: 't-1', stateCategory }, STATES, 'released')).toEqual({ kind: 'pointer-only' });
        expect(planAnswerMark({ teamId: 't-1', stateCategory }, [])).toEqual({ kind: 'pointer-only' });
    });
});

describe('the Question preset', () => {
    const rules = (typeId: string): FieldSetEntry[] => QUESTION_TYPE_PRESET.fields.map((f) => ({ typeId, projectId: null, builtInField: f.field, customFieldId: null, requirement: f.requirement }));

    it('asks only what each field allows, and shows the answer', () => {
        for (const f of QUESTION_TYPE_PRESET.fields) expect(allowedRequirements(f.field)).toContain(f.requirement);
        expect(typeShowsAnswer(rules('q'), 'q')).toBe(true);
    });

    it('a type shows the answer by its rules alone, hidden by default and never by name', () => {
        expect(typeShowsAnswer([], 'q')).toBe(false);
        expect(typeShowsAnswer(rules('q'), 'another')).toBe(false);
    });
});
