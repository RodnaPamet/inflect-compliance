/**
 * The flow view's rule graph (Islestone module A36d; Islestone's
 * `tests/unit/automation/rule-graph.test.ts`, sub-phase 5.1c, same licensor): one
 * card per rule, a Next and an Otherwise arrow from a rule's own fields, the cards a
 * filter left out and an archived end, a layout stable under the rules' order and
 * safe over a loop, and the pre-check of a new arrow equal to the save's loop walk.
 *
 * Islestone draws its random workspaces with fast-check, which this repository does
 * not have: here a seeded generator draws them, so a failure names its seed.
 */
import { chainWouldCycle } from '@/app-layer/usecases/pm/automation-rule';
import { parseActionConfig } from '@/lib/pm/automation/action-config';
import { actionKeysFor } from '@/lib/pm/automation/action-keys';
import { keyName } from '@/lib/pm/automation/rule-draft';
import {
    GONE_CARD,
    RULE_CARD,
    arrowWouldCycle,
    buildRuleGraph,
    checkArrow,
    goneCardId,
    layoutRuleGraph,
    type RuleGraphRule,
} from '@/lib/pm/automation/rule-graph';

function rule(id: string, over: Partial<RuleGraphRule> = {}): RuleGraphRule {
    return {
        id,
        name: `Rule ${id}`,
        projectId: null,
        status: 'ENABLED',
        held: null,
        triggerEvent: 'COMMENT_ADDED',
        conditions: null,
        actionType: 'NOTIFY',
        actionConfig: { words: 'x', roles: ['ASSIGNEE'], userIds: [], recipientListIds: [] },
        nextRuleId: null,
        elseRuleId: null,
        nextRuleDelayMinutes: 0,
        ...over,
    };
}

describe('buildRuleGraph', () => {
    it('draws one card per rule and a Next and an Otherwise arrow from its fields', () => {
        const rules = [rule('a', { nextRuleId: 'b', elseRuleId: 'c', nextRuleDelayMinutes: 15 }), rule('b'), rule('c')];
        const g = buildRuleGraph(rules);
        expect(g.cards.map((c) => [c.id, c.kind])).toEqual([
            ['a', 'rule'],
            ['b', 'rule'],
            ['c', 'rule'],
        ]);
        expect(g.arrows).toEqual([
            { id: 'next:a', source: 'a', target: 'b', branch: 'next', delayMinutes: 15 },
            { id: 'otherwise:a', source: 'a', target: 'c', branch: 'otherwise', delayMinutes: 0 },
        ]);
    });

    it('adds a rule a filter left out when an arrow leads to it, marked, and a placeholder for an end the read does not hold', () => {
        const all = [rule('a', { nextRuleId: 'b', elseRuleId: 'zz' }), rule('b'), rule('c')];
        const g = buildRuleGraph([all[0]!], all);
        expect(g.cards).toEqual([
            { id: 'a', kind: 'rule', rule: all[0], outsideFilter: false },
            { id: 'b', kind: 'rule', rule: all[1], outsideFilter: true },
            { id: goneCardId('zz'), kind: 'gone', ruleId: 'zz' },
        ]);
        expect(g.arrows.map((a) => a.target)).toEqual(['b', goneCardId('zz')]);
        // A rule no shown rule leads to is not drawn.
        expect(g.cards.some((c) => c.id === 'c')).toBe(false);
    });

    it('draws a gone end once however many arrows lead to it', () => {
        const g = buildRuleGraph([rule('a', { nextRuleId: 'x', elseRuleId: 'x' }), rule('b', { nextRuleId: 'x' })]);
        expect(g.cards.filter((c) => c.kind === 'gone')).toHaveLength(1);
        expect(g.arrows).toHaveLength(3);
    });

    it('is safe over a loop the engine would refuse (one pass, no walk)', () => {
        const g = buildRuleGraph([rule('a', { nextRuleId: 'b' }), rule('b', { nextRuleId: 'a' })]);
        expect(g.arrows).toHaveLength(2);
        const pos = layoutRuleGraph(g);
        expect([...pos.keys()].sort()).toEqual(['a', 'b']);
    });
});

const ids = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'];
const seeds = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

/** A stream of numbers in [0, 1) that a seed fixes (mulberry32). */
function numbers(seed: number): () => number {
    let a = seed;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let x = Math.imul(a ^ (a >>> 15), 1 | a);
        x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
}
const oneOf = <T,>(next: () => number, from: readonly T[]): T => from[Math.floor(next() * from.length)]!;
function shuffled<T>(next: () => number, from: readonly T[]): T[] {
    return from
        .map((value) => ({ value, at: next() }))
        .sort((a, b) => a.at - b.at)
        .map((x) => x.value);
}
/** A random workspace of rules whose arrows point among themselves, sometimes at a missing one. */
function workspace(next: () => number): RuleGraphRule[] {
    const target = () => (next() < 0.35 ? null : oneOf(next, [...ids, 'gone1']));
    const present = shuffled(next, ids).slice(0, 1 + Math.floor(next() * ids.length));
    return present.map((id) => rule(id, { nextRuleId: target(), elseRuleId: target(), nextRuleDelayMinutes: Math.floor(next() * 61) }));
}

describe('layoutRuleGraph', () => {
    it('places every card, never two at the same place, whatever the order of the rules', () => {
        const wrong = seeds(60).filter((seed) => {
            const next = numbers(seed);
            const rules = workspace(next);
            const graph = buildRuleGraph(rules);
            const pos = layoutRuleGraph(graph);
            const placed = JSON.stringify([...pos.keys()].sort()) === JSON.stringify(graph.cards.map((c) => c.id));
            const apart = new Set([...pos.values()].map((p) => `${p.x},${p.y}`)).size === pos.size;
            const again = layoutRuleGraph(buildRuleGraph(shuffled(next, rules)));
            const same = graph.cards.every((c) => JSON.stringify(again.get(c.id)) === JSON.stringify(pos.get(c.id)));
            return !(placed && apart && same && again.size === pos.size);
        });
        expect(wrong).toEqual([]);
    });

    it('does not overlap two cards', () => {
        const wrong = seeds(60).filter((seed) => {
            const graph = buildRuleGraph(workspace(numbers(seed)));
            const pos = layoutRuleGraph(graph);
            const boxes = graph.cards.map((c) => ({ ...pos.get(c.id)!, ...(c.kind === 'rule' ? RULE_CARD : GONE_CARD) }));
            return boxes.some((a, i) => boxes.slice(i + 1).some((b) => !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y)));
        });
        expect(wrong).toEqual([]);
    });

    it('lays an Otherwise rule out below the Next rule, whatever their ids: its arrow leaves the card at its foot', () => {
        const wrong = (['b', 'c'] as const).filter((next) => {
            const other = next === 'b' ? 'c' : 'b';
            const pos = layoutRuleGraph(buildRuleGraph([rule('a', { nextRuleId: next, elseRuleId: other }), rule('b', { nextRuleId: 'd' }), rule('c', { nextRuleId: 'e', elseRuleId: 'f' }), rule('d'), rule('e'), rule('f')]));
            return !(pos.get(other)!.y > pos.get(next)!.y && pos.get('f')!.y > pos.get('e')!.y);
        });
        expect(wrong).toEqual([]);
    });

    it('lays the rules no arrow touches out in rows below the connected ones', () => {
        const g = buildRuleGraph([rule('a', { nextRuleId: 'b' }), rule('b'), rule('c'), rule('d'), rule('e'), rule('f')]);
        const pos = layoutRuleGraph(g);
        const connectedBottom = Math.max(pos.get('a')!.y, pos.get('b')!.y) + RULE_CARD.height;
        expect(['c', 'd', 'e', 'f'].filter((id) => pos.get(id)!.y <= connectedBottom)).toEqual([]);
        expect(pos.get('c')!.y).toBe(pos.get('e')!.y);
        expect(pos.get('f')!.y).toBeGreaterThan(pos.get('c')!.y);
        // The Next rule is laid to the right of its source.
        expect(pos.get('b')!.x).toBeGreaterThan(pos.get('a')!.x);
    });
});

/** The page's answer to "which of this rule's action keys does the person lack" (`RuleFlow`'s). */
const lacking = (held: readonly string[]) => (r: RuleGraphRule) => {
    const action = parseActionConfig(r.actionType, r.actionConfig);
    return (action ? actionKeysFor(action) : []).map(keyName).filter((k) => !held.includes(k));
};

describe('checkArrow', () => {
    const all = lacking(['pm_work_items.edit', 'pm_work_items.assign', 'pm_work_items.comment', 'pm_work_items.create', 'pm_projects.view', 'pm_goals.view']);

    it('refuses the rule itself, an unknown rule and an unchanged arrow', () => {
        const rules = [rule('a', { nextRuleId: 'b' }), rule('b')];
        expect(checkArrow(rules, { sourceId: 'a', branch: 'next', targetId: 'a' }, all)).toEqual({ ok: false, reason: 'SELF' });
        expect(checkArrow(rules, { sourceId: 'a', branch: 'next', targetId: 'zz' }, all)).toEqual({ ok: false, reason: 'UNKNOWN_RULE' });
        expect(checkArrow(rules, { sourceId: 'a', branch: 'next', targetId: 'b' }, all)).toEqual({ ok: false, reason: 'UNCHANGED' });
        expect(checkArrow(rules, { sourceId: 'a', branch: 'otherwise', targetId: 'b' }, all)).toEqual({ ok: true });
    });

    it("holds the save's scope rule: a project rule only from the same project", () => {
        const rules = [rule('w'), rule('p', { projectId: 'P' }), rule('q', { projectId: 'Q' }), rule('p2', { projectId: 'P' })];
        expect(checkArrow(rules, { sourceId: 'w', branch: 'next', targetId: 'p' }, all)).toEqual({ ok: false, reason: 'OUT_OF_SCOPE' });
        expect(checkArrow(rules, { sourceId: 'q', branch: 'next', targetId: 'p' }, all)).toEqual({ ok: false, reason: 'OUT_OF_SCOPE' });
        expect(checkArrow(rules, { sourceId: 'p2', branch: 'next', targetId: 'p' }, all)).toEqual({ ok: true });
        expect(checkArrow(rules, { sourceId: 'p', branch: 'next', targetId: 'w' }, all)).toEqual({ ok: true });
    });

    it('refuses an arrow that would lead back to its rule, through either branch', () => {
        const rules = [rule('a', { nextRuleId: 'b' }), rule('b', { elseRuleId: 'c' }), rule('c')];
        expect(checkArrow(rules, { sourceId: 'c', branch: 'next', targetId: 'a' }, all)).toEqual({ ok: false, reason: 'RULE_WOULD_CYCLE' });
        expect(checkArrow(rules, { sourceId: 'c', branch: 'otherwise', targetId: 'b' }, all)).toEqual({ ok: false, reason: 'RULE_WOULD_CYCLE' });
        expect(checkArrow(rules, { sourceId: 'a', branch: 'otherwise', targetId: 'c' }, all)).toEqual({ ok: true });
    });

    it("names the source action's keys the person does not hold (Islestone's decision 617)", () => {
        const rules = [rule('a', { actionType: 'ADD_COMMENT', actionConfig: { body: 'Hi' } }), rule('b')];
        expect(checkArrow(rules, { sourceId: 'a', branch: 'next', targetId: 'b' }, lacking(['pm_work_items.edit']))).toEqual({ ok: false, reason: 'ACTION_KEY_MISSING', keys: ['pm_work_items.comment'] });
        expect(checkArrow(rules, { sourceId: 'b', branch: 'next', targetId: 'a' }, lacking([]))).toEqual({ ok: true });
    });

    it('walks the loop exactly as the save does (`chainWouldCycle`)', () => {
        const drawn = seeds(300).map((seed) => {
            const next = numbers(seed);
            const rules = workspace(next);
            const from = oneOf(next, ids);
            const targets = shuffled(next, ids).slice(0, Math.floor(next() * 3));
            return { seed, here: arrowWouldCycle(rules, from, targets), save: chainWouldCycle(rules, from, targets) };
        });
        expect(drawn.filter((d) => d.here !== d.save)).toEqual([]);
        // Both answers were drawn, so the equality is about loops too.
        expect(new Set(drawn.map((d) => d.save)).size).toBe(2);
    });
});
