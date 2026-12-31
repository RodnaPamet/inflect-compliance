/**
 * A list asked for in a person's own words (roadmap 7.3): how the names in it
 * become the filters a saved view stores, what is refused and why, the address
 * the list has, and the sentence and chips it is told in. Pure. Against the
 * database: `tests/integration/pm-shown-list.test.ts`.
 */
import { choiceNamed, projectPageOf, readListRequest, STATUS_GROUPS, DUE_ASKED, type AskedList, type ListGround, type ListRequest, type Unclear } from '@/app-layer/domain/pm/list-request';
import { PmSavedViewConfigSchema } from '@/lib/pm/work-items/saved-view';
import { listAddress, opensToSave, readListAddress, savingAddress, type ListView } from '@/lib/pm/work-items/list-address';
import { choiceLabel, listFilters, listQueryOf } from '@/lib/pm/work-items/list-choices';
import { LIST_NOTES, listChips, listSentence, type ListTeller, type ShownFilter, type ShownList } from '@/lib/pm/work-items/list-words';
import { VIEW_FILTER_KEYS } from '@/lib/pm/work-items/view-keys';
import { LIST_CONFIG, LIST_GROUND, WEB_GROUND } from '../../helpers/pm-list-ground';
import { catalogTranslator } from '../../helpers/catalog-translator';

const read = (asked: Partial<AskedList>, ground: ListGround = LIST_GROUND): ListRequest => {
    const request = { leftOut: [], ...asked };
    const page = projectPageOf(request, ground);
    return readListRequest(request, page ? WEB_GROUND : ground, page);
};
const listOf = (asked: Partial<AskedList>) => {
    const got = read(asked);
    if (got.kind !== 'LIST') throw new Error(JSON.stringify(got));
    return got;
};
const unclearOf = (asked: Partial<AskedList>): Unclear[] => {
    const got = read(asked);
    if (got.kind !== 'UNCLEAR') throw new Error(JSON.stringify(got));
    return got.unclear;
};
const said = (unclear: Unclear[]) => unclear.map((u) => [u.filter, u.said, u.why, u.couldBe.map((c) => c.value)]);

describe('a list in a person’s words', () => {
    it('is the filters a saved view stores', () => {
        // "Open bugs assigned to Maria, due this week, not in a cycle."
        const got = listOf({ statusGroup: ['open'], type: ['bug'], assignee: ['Maria'], due: 'this_week', cycle: ['none'] });
        expect(got.view).toEqual({ filters: { stateCategory: ['BACKLOG', 'UNSTARTED', 'STARTED'], typeId: ['ty-bug'], assigneeId: ['u-maria'], cycleId: ['none'], due: ['next7d'] } });
        // A calendar week is not a filter of the list, and that is said.
        expect(got.notes).toEqual(['WEEK']);
        expect(PmSavedViewConfigSchema.safeParse(got.view).success).toBe(true);
    });

    it('takes every filter a saved view has', () => {
        const got = listOf({
            project: ['web', 'Site work'], statusGroup: ['done', 'cancelled'], priority: ['URGENT', 'NONE'], type: ['Task', 'ty-bug'], label: ['customer'], assignee: ['me', 'none'],
            waitingOn: ['ivan ivanov'], reviewer: ['Maya'], agent: ['nightly', 'any'], cycle: ['current', 'Launch'], milestone: ['beta', 'none'], goal: ['Fewer calls'], initiative: ['new portal'], due: 'overdue',
        });
        expect(got.view.filters).toEqual({
            stateCategory: ['DONE', 'CANCELLED'], priority: ['URGENT', 'NONE'], typeId: ['ty-task', 'ty-bug'], labelId: ['l-all'], assigneeId: ['u-ivan', 'none'], projectId: ['p-web', 'p-ops'],
            cycleId: ['current', 'c-5'], milestoneId: ['m-beta', 'none'], waitingOnId: ['u-ivan'], reviewerId: ['u-maya'], delegate: ['ag-1', 'any'], goalId: ['g-1'], initiativeId: ['i-1'], due: ['overdue'],
        });
        // The list's own rule, said where the request runs against it.
        expect(got.notes).toEqual(['DUE_IS_OPEN']);
        const status = listOf({ project: ['WEB'], status: ['in qa'] });
        expect(status.view).toEqual({ projectKey: 'WEB', filters: { stateId: ['s-qa'] } });
        expect(new Set([...Object.keys(got.view.filters), ...Object.keys(status.view.filters)])).toEqual(new Set(VIEW_FILTER_KEYS));
    });

    it('takes a project’s own fields, and opens its page for them', () => {
        const got = listOf({ project: ['Client portal'], fields: ['severity = high', 'Severity: none', 'Owner = me', 'Approved = yes', 'Ticket = any'], sort: 'Severity', due: 'next_7_days' });
        expect(got.view).toEqual({
            projectKey: 'WEB',
            filters: { due: ['next7d'], 'cf.f-sev': ['f-sev-high', 'none'], 'cf.f-own': ['u-ivan'], 'cf.f-ok': ['checked'], 'cf.f-ref': ['set'] },
            sort: 'cf:f-sev',
            layout: 'list',
        });
        expect(got.notes).toEqual([]);
        expect(listOf({ project: ['WEB'], groupBy: 'Owner' }).view).toEqual({ projectKey: 'WEB', filters: {}, lanes: 'cf:f-own', layout: 'board' });
    });

    it('opens the layout an order or lanes are drawn in, and says when an order waits for it', () => {
        expect(listOf({ sort: 'due', words: ' login ' }).view).toEqual({ filters: {}, q: 'login', sort: 'due', layout: 'list' });
        const board = listOf({ groupBy: 'waiting_on', sort: 'due', layout: 'timeline' });
        expect([board.view, board.notes]).toEqual([{ filters: {}, sort: 'due', lanes: 'waitingOn', layout: 'board' }, ['ORDER_IN_LIST']]);
        expect(listOf({ layout: 'calendar', project: ['old'] })).toMatchObject({ view: { layout: 'calendar', filters: { projectId: ['p-old'] } }, notes: ['ARCHIVED'] });
        // A filter for finished work beside a due date finds nothing, by a single status too.
        expect(listOf({ project: ['WEB'], status: ['Live'], due: 'overdue' }).notes).toEqual(['DUE_IS_OPEN']);
    });

    it('is every work item only where everything was asked for', () => {
        expect(read({})).toMatchObject({ kind: 'LIST', view: { filters: {} } });
        // Nothing the filters say: a list of everything would pass for an answer.
        expect(read({ leftOut: ['created by Maria'] })).toEqual({ kind: 'NOTHING' });
        expect(read({ leftOut: ['created by Maria'], sort: 'due' })).toEqual({ kind: 'NOTHING' });
        expect(read({ leftOut: ['created by Maria'], words: 'login' }).kind).toBe('LIST');
    });
});

describe('a name that is not clear', () => {
    it('is never guessed: two of one name come back, told apart', () => {
        const two = { ...LIST_GROUND, members: [...LIST_GROUND.members, { id: 'u-maria2', name: 'Maria Koleva', email: 'k@example.test', image: null }] };
        const got = read({ assignee: ['Maria'], statusGroup: ['open'] }, two);
        expect(got).toMatchObject({ kind: 'UNCLEAR', unclear: [{ filter: 'assignee', said: 'Maria', why: 'SEVERAL', more: 0 }] });
        expect(got.kind === 'UNCLEAR' && got.unclear[0]!.couldBe.map((c) => c.name)).toEqual(['Maria Petrova', 'Maria Koleva']);
        expect(read({ assignee: ['Maria Koleva'] }, two)).toMatchObject({ view: { filters: { assigneeId: ['u-maria2'] } } });
        // The id the answer gave is taken as it is.
        expect(read({ assignee: ['u-maria2'] }, two)).toMatchObject({ view: { filters: { assigneeId: ['u-maria2'] } } });
        // A label two teams have: the project says which.
        expect(said(unclearOf({ label: ['Urgent fix'] }))).toEqual([['label', 'Urgent fix', 'SEVERAL', ['l-web', 'l-ops']]]);
        expect(listOf({ label: ['Urgent fix'], project: ['OPS'] }).view.filters).toEqual({ labelId: ['l-ops'], projectId: ['p-ops'] });
        expect(said(unclearOf({ cycle: ['4'] }))).toEqual([['cycle', '4', 'SEVERAL', ['c-4', 'c-o']]]);
    });

    it('is only what it could be where a part of it is known', () => {
        expect(said(unclearOf({ project: ['portal'] }))).toEqual([['project', 'portal', 'UNKNOWN', ['p-web']]]);
        expect(said(unclearOf({ type: ['Epic'] }))).toEqual([['type', 'Epic', 'UNKNOWN', ['ty-bug', 'ty-task']]]);
        expect(said(unclearOf({ assignee: ['Mar'] }))).toEqual([['assignee', 'Mar', 'UNKNOWN', ['u-maria']]]);
        // A family name two people share between them is not one of them.
        expect(said(unclearOf({ assignee: ['Georgi'] }))[0]![2]).toBe('UNKNOWN');
        // Of another project than the one named: said, never taken.
        expect(said(unclearOf({ milestone: ['Roof'], project: ['WEB'] }))).toEqual([['milestone', 'Roof', 'UNKNOWN', ['m-roof']]]);
    });

    it('reads the same for what there is not and what the person may not see', () => {
        // The ground holds what the person may see, so a hidden project is not in it, and nothing says that it is there.
        const hidden = { ...LIST_GROUND, config: { ...LIST_CONFIG, projects: LIST_CONFIG.projects.filter((p) => p.id !== 'p-ops') } };
        const [secret, invented] = ['Site work', 'Site tour'].map((name) => read({ project: [name] }, hidden));
        expect(JSON.stringify(secret).replace('Site work', '')).toBe(JSON.stringify(invented).replace('Site tour', ''));
    });

    it('is a filter only one project’s page has, without that project', () => {
        expect(said(unclearOf({ status: ['In QA'] }))).toEqual([['status', 'In QA', 'ONE_PROJECT', ['p-web', 'p-ops']]]);
        expect(said(unclearOf({ status: ['Live'], project: ['WEB', 'OPS'] }))).toEqual([['status', 'Live', 'ONE_PROJECT', ['p-web']]]);
        expect(said(unclearOf({ fields: ['Severity = High'], sort: 'Severity', groupBy: 'Severity' }))).toEqual([
            ['fields', 'Severity = High', 'ONE_PROJECT', []],
            ['sort', 'Severity', 'ONE_PROJECT', []],
            ['groupBy', 'Severity', 'ONE_PROJECT', []],
        ]);
        // The project is asked first where it is the one that is not clear.
        expect(said(unclearOf({ status: ['Live'], project: ['Portal'] }))).toEqual([['project', 'Portal', 'UNKNOWN', ['p-web']]]);
    });

    it('is a field, or a value of one, that the list cannot be filtered by', () => {
        const project = ['WEB'];
        expect(said(unclearOf({ project, fields: ['Size = 3'] }))[0]!.slice(0, 3)).toEqual(['fields', 'Size = 3', 'UNKNOWN']);
        expect(said(unclearOf({ project, fields: ['Old field = any'] }))[0]![2]).toBe('UNKNOWN');
        expect(said(unclearOf({ project, fields: ['Severity = Medium'] }))).toEqual([['fields', 'Severity = Medium', 'UNKNOWN', ['f-sev-high', 'f-sev-low']]]);
        expect(said(unclearOf({ project, fields: ['Ticket = 4711'] }))[0]![2]).toBe('PRESENCE_ONLY');
        expect(said(unclearOf({ project, fields: ['Approved = maybe'] }))[0]![2]).toBe('UNKNOWN');
        expect(said(unclearOf({ project, fields: ['Approved = yes', 'Approved = no'] }))[0]).toEqual(['fields', 'Approved = no', 'ONE_VALUE', []]);
        expect(said(unclearOf({ project, groupBy: 'Ticket' }))).toEqual([['groupBy', 'Ticket', 'NOT_BY_THIS', []]]);
    });

    it('is a kind there is nothing of, and at most eight are named', () => {
        const bare = { ...LIST_GROUND, config: { ...LIST_CONFIG, goals: [], cycles: [] } };
        expect(read({ goal: ['Fewer calls'], cycle: ['none'] }, bare)).toMatchObject({ kind: 'UNCLEAR', unclear: [{ filter: 'cycle', why: 'NO_FILTER' }, { filter: 'goal', why: 'NO_FILTER' }] });
        const many = Array.from({ length: 11 }, (_, i) => ({ value: `x${i}`, name: 'Twin' }));
        const got = choiceNamed('twin', many);
        expect(got).toMatchObject({ why: 'SEVERAL', more: 3 });
        expect('couldBe' in got && got.couldBe).toHaveLength(8);
    });

    it('is the one person who is here before others of the name who are away, and who is away when nobody here has it (8.1d)', () => {
        const person = (value: string, name: string | null, away?: 'NO_SEAT' | 'DEACTIVATED') => ({ value, name, email: '', ...(away && { away }) });
        const people = [person('u-1', 'Maria Petrova'), person('u-2', 'Maria Ivanova', 'DEACTIVATED'), person('u-3', 'Maria Petrova', 'DEACTIVATED'), person('u-4', 'Late', 'NO_SEAT')];
        const found = (said: string, among = people) => {
            const got = choiceNamed(said, among, { people: true });
            return 'choice' in got ? got.choice.value : [got.why, got.couldBe.map((c) => c.value)];
        };
        expect([found('Maria'), found('maria petrova'), found('Maria Ivanova'), found('late')]).toEqual(['u-1', 'u-1', 'u-2', 'u-4']);
        // Two who are here, or none, are still several; whoever is here is named first.
        expect(found('Maria', [...people.slice(1), person('u-5', 'Maria Koleva'), person('u-6', 'Maria Stoeva')])).toEqual(['SEVERAL', ['u-5', 'u-6', 'u-2', 'u-3']]);
        expect(found('Maria', people.slice(1))).toEqual(['SEVERAL', ['u-2', 'u-3']]);
        // An account without a name is called so, never by its id or by nothing.
        const t = catalogTranslator('en');
        const words = (key: string, values?: Record<string, string | number>) => t(`modules.pm.workItems.${key}`, values);
        expect(choiceLabel(words, 'assigneeId', person('u-7', null, 'DEACTIVATED'))).toBe('Unknown member (deactivated)');
    });
});

describe('the address of a list', () => {
    const views: ListView[] = [
        { filters: {} },
        { filters: { stateCategory: ['BACKLOG', 'STARTED'], due: ['overdue'] }, q: 'a & b=c, d', sort: 'cf:f1', lanes: 'waitingOn', layout: 'calendar' },
        { projectKey: 'WEB', filters: { 'cf.f1': ['o1', 'none'], stateId: ['s1'] }, lanes: 'cf:f1', layout: 'board' },
    ];
    it.each(views.map((v) => [listAddress(v), v] as const))('%s reads back as the list it is', (address, view) => {
        expect(readListAddress(address)).toEqual(view);
    });

    it('is only one of the list’s two pages, with what the list reads', () => {
        for (const no of ['', '/pm/work-items/x', '/pm/projects', '/pm/projects/a/b', '//evil.test/pm/work-items', 'https://evil.test/pm/work-items', '/pm/work-items?view=1', '/pm/work-items?save=view', '/pm/work-items?sort=asked', '/pm/work-items?lanes=x', '/pm/work-items?layout=x', '/pm/work-items?q=', `/pm/work-items?q=${'x'.repeat(201)}`, `/pm/work-items?typeId=${'x'.repeat(65)}`, `/pm/work-items?typeId=${Array(101).fill('x').join(',')}`, '/pm/projects/web-1?due=overdue'])
            expect([no, readListAddress(no)]).toEqual([no, null]);
    });

    it('asks the page for its "Save view", and is not a part of the list', () => {
        expect([savingAddress('/pm/work-items'), savingAddress('/pm/work-items?due=overdue')]).toEqual(['/pm/work-items?save=view', '/pm/work-items?due=overdue&save=view']);
        expect([opensToSave(new URLSearchParams('save=view')), opensToSave(new URLSearchParams('save=1')), opensToSave(null)]).toEqual([true, false, false]);
    });
});

describe('a list in words', () => {
    const tell = (locale: 'en' | 'bg'): ListTeller => {
        const t = catalogTranslator(locale);
        return { list: (key, values) => t(`modules.pm.workItems.${key}`, values), says: (key, values) => t(`modules.pm.assistant.list.${key}`, values) };
    };
    const shown = (view: ListView, ground = WEB_GROUND): Omit<ShownList, 'count' | 'maySave'> => {
        const offered = [...listFilters(ground.config, ground.members, ground.delegates, {}), ...listFilters(ground.config, ground.members, ground.delegates, { projectId: 'p-web', teamId: 't-web' })];
        const filters = Object.entries(view.filters).map(([key, values]): ShownFilter => {
            const f = offered.find((o) => o.key === key)!;
            return { key, field: f.field, values: values.map((v) => f.options.find((o) => o.value === v) ?? { value: v, gone: true }) };
        });
        return { filters, q: view.q ?? null, sort: view.sort ? { by: view.sort } : null, lanes: view.lanes ? { by: view.lanes } : null, layout: view.layout ?? null };
    };

    it('says every part of it, in English and in Bulgarian', () => {
        const { view } = listOf({ statusGroup: ['open'], type: ['Bug', 'Task'], assignee: ['Maria', 'none'], due: 'this_week', cycle: ['none'], sort: 'due' });
        expect(listSentence(tell('en'), shown(view))).toBe('Open, of the type Bug or Task, assigned to Maria Petrova or assigned to nobody, in no cycle, due in the next 7 days, the soonest due first.');
        expect(listSentence(tell('bg'), shown(view))).toBe('Отворени, от вид Bug или Task, с изпълнител Maria Petrova или без изпълнител, извън цикъл, със срок до 7 дни, с най-близък срок първи.');
        expect(listSentence(tell('en'), shown({ filters: {} }))).toBe('All work items.');
        expect(listSentence(tell('en'), shown({ filters: { stateCategory: ['DONE'], labelId: ['l-0'], 'cf.f-sev': ['f-sev-high', 'none'] }, q: 'login', lanes: 'assignee', layout: 'board' }))).toBe(
            'Done, labelled not available, Severity: High or No value, with the words “login”, as a board by assignee.',
        );
    });

    it('has a clause for every filter, fixed value, order, layout and note, in both languages', () => {
        for (const locale of ['en', 'bg'] as const) {
            const t = tell(locale);
            const offered = [...listFilters(WEB_GROUND.config, WEB_GROUND.members, WEB_GROUND.delegates, {}), ...listFilters(WEB_GROUND.config, WEB_GROUND.members, WEB_GROUND.delegates, { projectId: 'p-web', teamId: 't-web' })];
            for (const f of offered)
                for (const o of f.options) {
                    const text = listSentence(t, { filters: [{ key: f.key, field: f.field, values: [o] }], q: null, sort: null, lanes: null, layout: null });
                    expect(text).toMatch(/^\p{Lu}[^{}]+\.$/u);
                    expect(text).not.toMatch(/modules\.|filter\.|alone\.|undefined/);
                }
            for (const note of LIST_NOTES) expect(t.says(`notes.${note}`)).toMatch(/\.$/);
            for (const layout of ['list', 'board', 'timeline', 'calendar'] as const) expect(listSentence(t, { filters: [], q: null, sort: null, lanes: null, layout })).not.toMatch(/layout\./);
            for (const by of ['manual', 'updated', 'created', 'due', 'priority', 'key']) expect(listSentence(t, { filters: [], q: null, sort: { by }, lanes: null, layout: 'list' })).not.toMatch(/sort\./);
        }
    });

    it('is chips under the filters’ own names, each value named', () => {
        const chips = listChips(tell('en'), shown({ filters: { priority: ['HIGH', 'NONE'], cycleId: ['c-4', 'none'], 'cf.f-ok': ['checked'] }, q: 'login' }));
        expect(chips.map((c) => [c.label, c.value])).toEqual([['Priority', 'High or No priority'], ['Cycle', 'Cycle 4 · Web or No cycle'], ['Approved', 'Checked'], ['Search', 'login']]);
    });
});

describe('the words of the tool', () => {
    it('stand for what the list has', () => {
        expect(new Set(Object.values(STATUS_GROUPS).flat())).toEqual(new Set(['BACKLOG', 'UNSTARTED', 'STARTED', 'DONE', 'CANCELLED']));
        const due = listFilters(LIST_CONFIG, [], [], {}).find((f) => f.key === 'due')!.options.map((o) => o.value);
        expect(new Set(Object.values(DUE_ASKED))).toEqual(new Set(due));
        // The page's query is made of what a view stores: a field's condition apart, one of an unknown field left out.
        expect(listQueryOf({ due: ['overdue'], typeId: ['a', 'b'], labelId: [], 'cf.f1': ['o1', 'none'], 'cf.f2': ['set'], 'cf.f3': ['checked'] }, (id) => ({ f1: 'SELECT', f3: 'CHECKBOX' }) [id] as 'SELECT' | undefined)).toEqual({
            filters: { due: 'overdue', typeId: 'a,b' },
            customFields: { f1: 'any:o1,none', f3: 'is:true' },
        });
    });
});
