/**
 * Workflow states by category (Islestone module, A10a): the category
 * partition, the pure transition check with its discriminated errors and
 * display-name messages, and the lifecycle effects every path applies,
 * waiting on cleared into a closed category among them.
 *
 * Copied from Islestone's `tests/unit/domain/workflow-state.test.ts` (same
 * licensor).
 */
import type { WorkflowStateCategory } from '@prisma/client';

import {
    CLOSED_CATEGORIES,
    DEFAULT_TEAM_WORKFLOW,
    OPEN_CATEGORIES,
    WORKFLOW_STATE_CATEGORIES,
    checkWorkflowStateTransition,
    formatStateTransitionError,
    isClosedCategory,
    stateTransitionEffects,
    type StateRef,
} from '@/app-layer/domain/pm/workflow-state';

const state = (over: Partial<StateRef> = {}): StateRef => ({ id: 's1', teamId: 't1', name: 'Todo', category: 'UNSTARTED', archivedAt: null, ...over });
const NOW = new Date('2030-01-01T00:00:00Z');

describe('categories', () => {
    it('open and closed partition the enum, with no overlap, in Islestone\'s spelling', () => {
        expect([...OPEN_CATEGORIES, ...CLOSED_CATEGORIES].sort()).toEqual([...WORKFLOW_STATE_CATEGORIES].sort());
        expect(OPEN_CATEGORIES.filter((c) => (CLOSED_CATEGORIES as readonly string[]).includes(c))).toEqual([]);
        expect(WORKFLOW_STATE_CATEGORIES).toContain('CANCELLED');
        expect(isClosedCategory('DONE')).toBe(true);
        expect(isClosedCategory('STARTED')).toBe(false);
    });

    it('the seeded workflow has one default and a DONE and a CANCELLED state', () => {
        expect(DEFAULT_TEAM_WORKFLOW.filter((s) => s.isDefault)).toHaveLength(1);
        expect(DEFAULT_TEAM_WORKFLOW.map((s) => s.category)).toEqual(expect.arrayContaining(['DONE', 'CANCELLED']));
    });
});

describe('checkWorkflowStateTransition', () => {
    it('allows any state to any other of the same team, closed ones included (reopen)', () => {
        expect(checkWorkflowStateTransition(state({ category: 'DONE', name: 'Done' }), state({ id: 's2', name: 'Todo' }))).toBeNull();
        expect(checkWorkflowStateTransition(state(), state({ id: 's2', category: 'CANCELLED', name: 'Cancelled' }))).toBeNull();
    });

    it('refuses a no-op, another team\'s state and an archived state, with display names', () => {
        const noOp = checkWorkflowStateTransition(state(), state());
        expect(noOp?.kind).toBe('no_op');
        expect(formatStateTransitionError(noOp!)).toBe('The work item is already in Todo.');
        const other = checkWorkflowStateTransition(state(), state({ id: 'x', teamId: 't2', name: 'Their Todo' }));
        expect(other?.kind).toBe('other_team');
        expect(formatStateTransitionError(other!)).toContain('Their Todo');
        const archived = checkWorkflowStateTransition(state(), state({ id: 'y', name: 'Old', archivedAt: NOW }));
        expect(archived?.kind).toBe('archived');
        expect(formatStateTransitionError(archived!)).toBe('Old is archived and takes no work items.');
    });
});

describe('stateTransitionEffects', () => {
    const cases: Array<[WorkflowStateCategory, WorkflowStateCategory, { startedAt?: Date | null }, Record<string, Date | null>]> = [
        ['UNSTARTED', 'STARTED', {}, { startedAt: NOW }],
        ['UNSTARTED', 'STARTED', { startedAt: new Date(0) }, {}],
        ['STARTED', 'DONE', { startedAt: new Date(0) }, { completedAt: NOW, waitingOnUserId: null }],
        ['STARTED', 'CANCELLED', {}, { cancelledAt: NOW, waitingOnUserId: null }],
        ['DONE', 'STARTED', { startedAt: new Date(0) }, { completedAt: null }],
        ['CANCELLED', 'DONE', {}, { cancelledAt: null, completedAt: NOW, waitingOnUserId: null }],
        ['BACKLOG', 'UNSTARTED', {}, {}],
    ];
    it.each(cases)('%s → %s', (from, to, item, expected) => {
        expect(stateTransitionEffects(from, to, item, NOW)).toEqual(expected);
    });
});

describe('stateTransitionEffects clears waiting on into a closed category (A10a)', () => {
    const ALL: WorkflowStateCategory[] = ['BACKLOG', 'UNSTARTED', 'STARTED', 'DONE', 'CANCELLED'];
    const pairs = ALL.flatMap((from) => ALL.map((to) => [from, to] as const));
    it.each(pairs)('%s → %s', (from, to) => {
        const effects = stateTransitionEffects(from, to, {}, NOW);
        const closes = to === 'DONE' || to === 'CANCELLED';
        expect('waitingOnUserId' in effects).toBe(closes);
        if (closes) expect(effects.waitingOnUserId).toBeNull();
    });
});
