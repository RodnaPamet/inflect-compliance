/**
 * How a proposed plan is read and laid out (Islestone module 7.1a), with no
 * database: the tree and its order, every fault named by the agent's own key and
 * all of them at once, the dates over a weekend and a holiday from an order and
 * lengths alone, a wished start and finish, and what a reviewer is shown.
 *
 * 2027-03-01 is a Monday.
 */
import { DEFAULT_LOOP_BOUNDS } from '@/app-layer/ai/assistant/tool-loop';
import { MAX_TOKENS } from '@/app-layer/ai/assistant/turn-provider';
import { drawPlan, layOutPlan, missedSinceProposed, type DrawnItem, type PlanFault, type PlanSetting } from '@/app-layer/domain/pm/plan';
import { scanInjection } from '@/app-layer/ai/guard/injection-scanner';
import { labelsByName, namedIn } from '@/app-layer/domain/pm/by-name';
import { fromEpochDay, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { computeSchedule } from '@/app-layer/domain/pm/schedule/engine';
import { ASSISTANT_PLAN_ITEMS } from '@/lib/pm/plan/in-an-answer';
import { planEstimate, planLines, planNumbers, planSections } from '@/lib/pm/plan/outline';
import { PlanRequest, type PlanRequestItem } from '@/lib/pm/plan/request';
import { PLAN_LIMITS, PlanShown, PlanStored, type PlanProposal } from '@/lib/pm/plan/types';

type Item = PlanRequestItem['items'][number];
const item = (key: string, over: Partial<Item> = {}): Item => ({ key, title: `Item ${key}`, type: 'Task', days: 1, ...over });
const plan = (items: Item[], over: Partial<PlanRequestItem> = {}): PlanRequestItem => PlanRequest.parse({ projectId: 'p1', title: 'Launch', items, ...over });
const said = (faults: readonly PlanFault[]) => faults.map((f) => `${f.key ?? '-'}: ${f.says}`);
const drawn = (items: Item[], over: Partial<PlanRequestItem> = {}): readonly DrawnItem[] => {
    const { items: read, faults } = drawPlan(plan(items, over));
    expect(said(faults)).toEqual([]);
    return read!;
};

const MONDAY = toEpochDay('2027-03-01');
const setting = (over: Partial<PlanSetting> = {}): PlanSetting => ({
    from: MONDAY,
    calendar: { id: 'c', workingWeekdays: [1, 2, 3, 4, 5], holidays: [] },
    projectDue: null,
    milestoneDue: [],
    wishedFinish: null,
    ...over,
});
/** Each item's dates by key, `03-01..03-02`. */
function laid(items: readonly DrawnItem[], over: Partial<PlanSetting> = {}): Record<string, string> {
    const layout = layOutPlan(items, setting(over));
    if (!layout.ok) throw new Error(said(layout.faults).join('\n'));
    const short = (d: number) => fromEpochDay(d).slice(5);
    return Object.fromEntries(items.map((i, at) => [i.key, `${short(layout.items[at]!.start)}..${short(layout.items[at]!.finish)}`]));
}
const refused = (items: readonly DrawnItem[], over: Partial<PlanSetting> = {}) => {
    const layout = layOutPlan(items, setting(over));
    return layout.ok ? [] : said(layout.faults);
};

describe('the tree of a plan', () => {
    it('stands milestone by milestone, a parent before its sub-items, those of no milestone last', () => {
        const items = drawn(
            [
                item('loose'),
                item('b1', { parent: 'b' }),
                item('a', { milestone: 'm2' }),
                item('b', { milestone: 'm1', days: null }),
                item('b2', { parent: 'b', milestone: 'm1', waitsFor: ['b1', 'a', 'b1'] }),
            ],
            { milestones: [{ key: 'm1', name: 'Beta' }, { key: 'm2', name: 'Launch' }] },
        );
        expect(items.map((i) => [i.key, i.parent, i.milestone, [...i.waitsFor], i.days])).toEqual([
            ['b', null, 0, [], null],
            ['b1', 0, 0, [], 1],
            ['b2', 0, 0, [1, 3], 1],
            ['a', null, 1, [], 1],
            ['loose', null, null, [], 1],
        ]);
    });

    it('names a key used twice, one that is no key, and every key that leads nowhere, all at once', () => {
        const { items, faults } = drawPlan(
            plan([item('a1'), item('a1'), item('Step 1'), item('a2', { parent: 'zz' }), item('a3', { waitsFor: ['a1', 'x', 'ENG-12'] }), item('a4', { milestone: 'm9' })], { milestones: [{ key: 'm1', name: 'Beta' }] }),
        );
        expect(items).toBeNull();
        expect(said(faults)).toEqual([
            '-: "Step 1" cannot be a key: use letters, digits, - and _, at most 40 of them.',
            'a1: two items have this key; give each its own.',
            'a2: its parent "zz" is not an item of the plan.',
            'a3: it waits for "x", "ENG-12", which are not items of the plan.',
            'a4: its milestone "m9" is not a milestone of the plan.',
        ]);
    });

    it('refuses a circle of parents, a fourth level, and a sub-item aimed elsewhere than its parent', () => {
        expect(said(drawPlan(plan([item('top'), item('a', { parent: 'b' }), item('b', { parent: 'a' })])).faults)).toEqual([
            '-: a, b stand beneath each other in a circle of parents. Take one parent out.',
        ]);
        const deep = [item('l1'), item('l2', { parent: 'l1' }), item('l3', { parent: 'l2' }), item('l4', { parent: 'l3' }), item('l5', { parent: 'l4' })];
        expect(said(drawPlan(plan(deep)).faults)).toEqual(['l4: it is 4 levels deep; a plan has at most 3.']);
        const milestones = [{ key: 'm1', name: 'Beta' }, { key: 'm2', name: 'Launch' }];
        expect(said(drawPlan(plan([item('a', { milestone: 'm1' }), item('a1', { parent: 'a', milestone: 'm2' }), item('b', { milestone: 'm2' })], { milestones })).faults)).toEqual([
            "a1: a sub-item has its parent's milestone; name m2 on the item at the top.",
        ]);
        expect(said(drawPlan(plan([item('a', { milestone: 'm1' })], { milestones })).faults)).toEqual(['m2: no item aims at this milestone; name it on an item, or leave it out.']);
    });

    it('asks a length of every item without sub-items, and of no other', () => {
        const { faults } = drawPlan(plan([item('a', { days: null }), item('a1', { parent: 'a', days: 0 }), item('a2', { parent: 'a', days: 1.5 }), item('a3', { parent: 'a', days: PLAN_LIMITS.days + 1 }), item('a4', { parent: 'a', days: null })]));
        const says = `it needs days, its length in whole working days from 1 to ${PLAN_LIMITS.days}.`;
        expect(faults).toEqual(['a1', 'a2', 'a3', 'a4'].map((key) => ({ key, says })));
    });

    it('holds a plan to its limits, and says which', () => {
        const many = Array.from({ length: PLAN_LIMITS.items + 1 }, (_, i) => item(`i${i}`));
        expect(said(drawPlan(plan(many)).faults)).toEqual([`-: the plan has 61 work items; the most is 60.`]);
        const linked = Array.from({ length: 15 }, (_, i) => item(`i${i}`, { waitsFor: Array.from({ length: i }, (_x, j) => `i${j}`) }));
        expect(said(drawPlan(plan(linked)).faults)).toEqual(['-: the plan has 105 waitsFor links; the most is 100.']);
        const long = 'x'.repeat(PLAN_LIMITS.descriptionLength);
        expect(said(drawPlan(plan(many.slice(0, 21).map((i) => ({ ...i, description: long })))).faults)).toEqual([expect.stringMatching(/^-: the plan's texts have \d+ characters together; the most is 40000\. Shorten the descriptions\.$/)]);
        expect(
            said(
                drawPlan(
                    plan([item('a', { title: '' }), item('b', { title: 'x'.repeat(201), description: `${long}y` })], {
                        title: '',
                        assumptions: ['x'.repeat(301)],
                        openQuestions: Array.from({ length: 11 }, () => 'Who?'),
                    }),
                ).faults,
            ),
        ).toEqual([
            '-: the plan has 11 open questions; the most is 10.',
            "-: the plan's title is empty.",
            'a: its title is empty.',
            'b: its title has 201 characters; the most is 200.',
            'b: its description has 2001 characters; the most is 2000.',
            '-: an assumption has 301 characters; the most is 300.',
        ]);
    });
});

describe('the dates of a plan', () => {
    it('come from the order and the lengths, over a weekend and a holiday', () => {
        const items = drawn([item('a', { days: 3 }), item('b', { days: 2, waitsFor: ['a'] }), item('c', { days: 2, waitsFor: ['b'] }), item('d', { days: 5 }), item('e', { days: 2 }), item('f', { days: 2, waitsFor: ['e'] })]);
        expect(laid(items)).toEqual({ a: '03-01..03-03', b: '03-04..03-05', c: '03-08..03-09', d: '03-01..03-05', e: '03-01..03-02', f: '03-03..03-04' });
        // Wednesday 3 March, the national day, is a day off: everything after it moves on.
        const holidays = [toEpochDay('2027-03-03')];
        expect(laid(items, { calendar: { id: 'c', workingWeekdays: [1, 2, 3, 4, 5], holidays } })).toEqual({ a: '03-01..03-04', b: '03-05..03-08', c: '03-09..03-10', d: '03-01..03-08', e: '03-01..03-02', f: '03-04..03-05' });
        // A team that works from Tuesday to Saturday.
        expect(laid(items, { calendar: { id: 'c', workingWeekdays: [2, 3, 4, 5, 6], holidays: [] } })).toEqual({ a: '03-02..03-04', b: '03-05..03-06', c: '03-09..03-10', d: '03-02..03-06', e: '03-02..03-03', f: '03-04..03-05' });
    });

    it('put a parent over its sub-items, and what waits for a parent after the last of them', () => {
        const items = drawn([
            item('p', { days: 99 }),
            item('p1', { parent: 'p', days: 2 }),
            item('p2', { parent: 'p', days: 4 }),
            item('after', { waitsFor: ['p'] }),
        ]);
        expect(laid(items)).toEqual({ p: '03-01..03-04', p1: '03-01..03-02', p2: '03-01..03-04', after: '03-05..03-05' });
    });

    it('start on the wished day, or the working day after it', () => {
        const items = drawn([item('a', { days: 2 })]);
        expect(laid(items, { from: toEpochDay('2027-03-06') })).toEqual({ a: '03-08..03-09' });
        const layout = layOutPlan(items, setting({ from: toEpochDay('2027-03-06') }));
        expect(layout).toMatchObject({ ok: true, start: toEpochDay('2027-03-08'), finish: toEpochDay('2027-03-09'), warnings: [] });
    });

    it('say what runs past the wished finish, the project and a milestone, naming the items that do the work', () => {
        const items = drawn(
            [item('p', { milestone: 'm1' }), item('p1', { parent: 'p', days: 2 }), item('p2', { parent: 'p', days: 5, waitsFor: ['p1'] }), item('z', { waitsFor: ['p2'], milestone: 'm2' })],
            { milestones: [{ key: 'm1', name: 'Beta' }, { key: 'm2', name: 'Launch' }] },
        );
        expect(laid(items)).toEqual({ p: '03-01..03-09', p1: '03-01..03-02', p2: '03-03..03-09', z: '03-10..03-10' });
        const at = (day: string) => toEpochDay(day);
        const layout = layOutPlan(items, setting({ wishedFinish: at('2027-03-09'), projectDue: at('2027-03-08'), milestoneDue: [at('2027-03-05'), null] }));
        expect(layout.ok && layout.warnings).toEqual([
            { code: 'AFTER_WISHED_FINISH', date: '2027-03-09', items: [3], milestone: null },
            { code: 'AFTER_PROJECT_DUE', date: '2027-03-08', items: [2, 3], milestone: null },
            { code: 'AFTER_MILESTONE_DUE', date: '2027-03-05', items: [2], milestone: 0 },
        ]);
        const fits = layOutPlan(items, setting({ wishedFinish: at('2027-03-10'), projectDue: at('2027-03-10'), milestoneDue: [at('2027-03-09'), null] }));
        expect(fits.ok && fits.warnings).toEqual([]);
    });

    it('cannot be given to a circle, not even one that runs through a parent, nor to a link inside a family', () => {
        const circle = drawn([item('a', { waitsFor: ['c'] }), item('b', { waitsFor: ['a'] }), item('c', { waitsFor: ['b'] })]);
        expect(refused(circle)).toEqual(['-: a, b, c wait for each other in a circle. Take one waitsFor out; a link of an item with sub-items holds for each of them.']);
        expect(refused(drawn([item('self', { waitsFor: ['self'] })]))).toEqual([expect.stringContaining('self wait for each other in a circle')]);
        const through = drawn([item('p'), item('p1', { parent: 'p' }), item('x', { waitsFor: ['p1'] }), item('p2', { parent: 'p' }), item('y', { waitsFor: ['x'] }), item('q', { waitsFor: ['y'] })]);
        expect(refused(through)).toEqual([]);
        const closed = through.map((i) => (i.key === 'p' ? { ...i, waitsFor: [through.findIndex((o) => o.key === 'q')] } : i));
        expect(refused(closed)[0]).toMatch(/p1, x, y, q wait for each other in a circle/);
        expect(refused(drawn([item('p'), item('p1', { parent: 'p', waitsFor: ['p'] })]))).toEqual(['p1: it waits for p, and one of the two stands beneath the other. Leave that link out.']);
        expect(refused(drawn([item('p', { waitsFor: ['p1'] }), item('p1', { parent: 'p' })]))).toEqual(['p: it waits for p1, and one of the two stands beneath the other. Leave that link out.']);
    });

    it('end within five years', () => {
        const chain = Array.from({ length: 12 }, (_, i) => item(`i${i}`, { days: 130, waitsFor: i ? [`i${i - 1}`] : [] }));
        expect(refused(drawn(chain))).toEqual([expect.stringMatching(/^-: the plan would finish on 2033-\d\d-\d\d, more than 5 years ahead\. Shorten it\.$/)]);
    });

    it('are the ones the timeline gives the same items once they are made: nothing starts too early', () => {
        const items = drawn([
            item('p', { days: null }),
            item('p1', { parent: 'p', days: 3 }),
            item('p2', { parent: 'p', days: 4, waitsFor: ['p1'] }),
            item('q', { days: 6, waitsFor: ['p'] }),
            item('r', { days: 1, waitsFor: ['q', 'p1'] }),
        ]);
        const calendar = { id: 'c', workingWeekdays: [1, 2, 3, 4, 5] as const, holidays: [toEpochDay('2027-03-03')] };
        const layout = layOutPlan(items, setting({ calendar }));
        if (!layout.ok) throw new Error('refused');
        const again = computeSchedule({
            asOf: MONDAY,
            calendars: [calendar],
            items: items.map((i, at) => ({
                id: String(at),
                calendarId: 'c',
                parentId: i.parent === null ? null : String(i.parent),
                plannedStart: layout.items[at]!.start,
                plannedFinish: layout.items[at]!.finish,
                status: 'open' as const,
                actualStart: null,
                actualFinish: null,
                milestoneDue: null,
                projectDue: layout.finish,
            })),
            edges: items.flatMap((i, at) => i.waitsFor.map((other) => ({ from: String(other), to: String(at) }))),
        });
        expect(again.ok && again.warnings).toEqual([]);
        expect(again.ok && again.items.map((i) => [i.earliestStart, i.earliestFinish, i.conflicts])).toEqual(layout.items.map((i) => [i.start, i.finish, []]));
    });
});

describe('a name in place of an id', () => {
    it('is the exact one, else the only one that differs in case; a team’s label wins over the workspace’s', () => {
        const names = new Map([['Bug', 1], ['Бъг', 2], ['task', 3], ['TASK', 4]]);
        expect(['Bug', 'bug', 'БЪГ', 'task', 'Task', 'Epic'].map((n) => namedIn(names, n))).toEqual([1, 1, 2, 3, null, null]);
        const labels = labelsByName([{ id: 't', name: 'web', teamId: 'team' }, { id: 'w', name: 'web', teamId: null }, { id: 'o', name: 'ops', teamId: null }]);
        expect([...labels.values()].map((l) => l.id).sort()).toEqual(['o', 't']);
    });
});

describe('what a reviewer is shown', () => {
    const named = (name: string) => ({ id: name, name });
    const row = (title: string, over: Partial<PlanProposal['items'][number]> = {}): PlanProposal['items'][number] => ({
        title,
        description: null,
        type: named('Задача'),
        labels: [],
        estimate: null,
        days: 2,
        startDate: '2027-03-01',
        dueDate: '2027-03-02',
        parent: null,
        milestone: null,
        waitsFor: [],
        ...over,
    });
    const shown: PlanProposal = {
        title: 'Пускане на пазара',
        project: named('Счетоводство'),
        startDate: '2027-03-01',
        finishDate: '2027-03-05',
        wishedStart: null,
        wishedFinish: '2027-03-04',
        milestones: [{ name: 'Бета', existingId: null, dueDate: '2027-03-04' }],
        items: [
            row('Подготовка', { milestone: 0, days: null, dueDate: '2027-03-04' }),
            row('Чернова на „общите условия“', { parent: 0, milestone: 0, estimate: 150, labels: [named('право')], description: 'Два реда.\nВтори ред.' }),
            row('Преглед', { parent: 0, milestone: 0, estimate: 60, waitsFor: [1], startDate: '2027-03-03', dueDate: '2027-03-04' }),
            row('Съобщение', { waitsFor: [0], startDate: '2027-03-05', dueDate: '2027-03-05', days: 1 }),
        ],
        estimateUnit: 'HOURS',
        assumptions: ['Екипът работи без отпуски.'],
        openQuestions: ['Кой одобрява бюджета?'],
        reliedOn: [{ id: 'w', key: 'PRA-1', title: 'Договор' }],
        warnings: [{ code: 'AFTER_WISHED_FINISH', date: '2027-03-04', items: [3], milestone: null }],
    };

    it('is numbered through the plan, under its milestones', () => {
        expect(PlanStored.parse(shown)).toEqual(shown);
        expect(planNumbers(shown.items)).toEqual(['1', '1.1', '1.2', '2']);
        expect(planSections(shown).map((s) => [s.milestone?.name ?? null, s.roots.map((r) => [r.number, r.children.map((c) => c.number)])])).toEqual([
            ['Бета', [['1', ['1.1', '1.2']]]],
            [null, [['2', []]]],
        ]);
        expect(planEstimate(shown.items)).toBe(210);
        expect(planEstimate([row('x')])).toBeNull();
    });

    it('holds every text of it in plain lines too', () => {
        expect(planLines(shown)).toEqual({
            milestones: 'Бета (2027-03-04)',
            items: [
                '1 Подготовка (Задача; 2027-03-01 – 2027-03-04; Бета)',
                '1.1 Чернова на „общите условия“ (Задача; 2027-03-01 – 2027-03-02; 2h 30m; #право; Бета)',
                'Два реда.',
                'Втори ред.',
                '1.2 Преглед (Задача; 2027-03-03 – 2027-03-04; 1h; Бета; < 1.1)',
                '2 Съобщение (Задача; 2027-03-05 – 2027-03-05; < 1)',
            ].join('\n'),
            reliedOn: 'PRA-1 Договор',
            warnings: '2027-03-04: 2',
        });
    });

    it('is shown without an item it relied on that the reader may not see', () => {
        const reader = { ...shown, reliedOn: [null, ...shown.reliedOn] };
        expect(PlanShown.parse(reader)).toEqual(reader);
        expect(PlanShown.parse(shown)).toEqual(shown);
        // What is stored always names it: who may not see it is asked each time it is read.
        expect(PlanStored.safeParse(reader).success).toBe(false);
        expect(planLines(reader)).toEqual({ ...planLines(shown), reliedOn: '—\nPRA-1 Договор' });
    });

    it('knows a due date that its work now ends after, and that it was not shown to miss', () => {
        const missed = (project: string | null, milestone: string | null = null, warnings = shown.warnings) => missedSinceProposed({ ...shown, warnings }, { project, milestones: [milestone] });
        // The plan ends on the 5th, and what aims at the milestone on the 4th.
        expect([missed(null), missed('2027-03-05'), missed(null, '2027-03-04')]).toEqual([null, null, null]);
        // The finish that was wished for is another day than the project's own.
        expect(missed('2027-03-04')).toEqual({ date: '2027-03-04', milestone: null });
        expect(missed(null, '2027-03-03')).toEqual({ date: '2027-03-03', milestone: 0 });
        // Shown to miss that very day, and no other.
        const told = [{ code: 'AFTER_PROJECT_DUE' as const, date: '2027-03-04', items: [3], milestone: null }];
        expect([missed('2027-03-04', null, told), missed('2027-03-03', null, told)]).toEqual([null, { date: '2027-03-03', milestone: null }]);
        // A parent's own dates are no work: only what stands beneath it can miss a day.
        expect(missedSinceProposed({ warnings: [], items: [{ ...shown.items[0]!, dueDate: '2027-03-31' }, shown.items[1]!] }, { project: '2027-03-30', milestones: [null] })).toBeNull();
    });

    // A workspace whose AI guard is strict refuses any finding, so no key of a plan may be one.
    it('is clean to the content guard as it is asked for and as it is stored', () => {
        const asked = plan([item('a')], { assumptions: ['x'], openQuestions: ['Who?'], reliedOn: ['PRA-1'], milestones: [{ key: 'm', name: 'Beta' }] });
        for (const payload of [asked, shown]) expect(scanInjection(JSON.stringify(payload)).ruleIds).toEqual([]);
    });

    it('is refused where a position names nothing', () => {
        const broken = (over: Partial<PlanProposal['items'][number]>) => PlanStored.safeParse({ ...shown, items: [row('a', over)], milestones: [], warnings: [] }).success;
        expect([{}, { parent: 0 }, { milestone: 0 }, { waitsFor: [0] }, { waitsFor: [5] }].map(broken)).toEqual([true, false, false, false, false]);
        expect(PlanStored.safeParse({ ...shown, warnings: [{ code: 'AFTER_PROJECT_DUE', date: '2027-03-04', items: [9], milestone: null }] }).success).toBe(false);
    });
});

describe('the plan an answer of the assistant writes (7.1b)', () => {
    it('fits the answer twice, once refused and once corrected, and is far below what a run may send', () => {
        // As the assistant is told to write it: a title of some eight words, one sentence of description, a length and what it waits for.
        const items = Array.from({ length: ASSISTANT_PLAN_ITEMS }, (_, i) =>
            item(`item-${i + 1}`, { title: 'Agree the opening hours with every branch manager', description: 'Done when each branch has signed the list of hours for the first month.', days: 3, ...(i > 0 ? { waitsFor: [`item-${i}`] } : {}) }),
        );
        // Four characters a token of English; Bulgarian takes about twice as many tokens for the same text.
        const tokens = (chars: number) => Math.ceil(chars / 4);
        const once = tokens(JSON.stringify({ items: [{ projectId: 'c'.repeat(25), title: 'Opening', items }] }).length);
        const TOKENS_A_SECOND = 75;
        expect(once * 2).toBeLessThan(MAX_TOKENS);
        // A quarter of the time is left for the reads before it and the sentence after it.
        expect((once * 2) / TOKENS_A_SECOND).toBeLessThan((DEFAULT_LOOP_BOUNDS.wallClockMs / 1000) * 0.75);
        expect(ASSISTANT_PLAN_ITEMS).toBeLessThan(PLAN_LIMITS.items);
    });
});
