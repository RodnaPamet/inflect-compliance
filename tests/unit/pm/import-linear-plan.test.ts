/**
 * A Linear issue as the import stages it, and its plan, pure (Islestone module
 * A40a; Islestone's owner decisions 727 to 731, 736 and 737). The mapping and its
 * suggestions are here too.
 */
const mockLinear: { current: { safeFetch(url: string, init?: RequestInit): Promise<Response> } | null } = { current: null };
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => mockLinear.current!.safeFetch(url, init),
}));

import { readLinearIssues } from '@/app-layer/integrations/providers/pm-import/linear';
import { issueAttachmentsOf, issuePeople, issueRelationsOf, planIssue, stagedTitle, type IssuePlanContext, type StagedIssue } from '@/app-layer/usecases/pm/import-issue-plan';
import { LINEAR_WORDS, linearFilesIn, linearFilesOf, stagedLinearIssueOf } from '@/app-layer/usecases/pm/import-linear-plan';
import { LinearMappingSchema, suggestLinearStatuses } from '@/lib/pm/import/linear-mapping';

import { buildLinearWorkspace, FILES, STATE } from '../../fixtures/pm-import/linear-workspace';
import { FakeLinear } from '../../helpers/pm-fake-linear';

const staged = new Map<string, StagedIssue>();
beforeAll(async () => {
    const fixture = buildLinearWorkspace(12);
    mockLinear.current = new FakeLinear(fixture);
    const { issues } = await readLinearIssues({ apiKey: fixture.apiKey }, 'team-alp', null);
    const sizes = new Map(Object.values(FILES).map((url) => [url as string, fixture.files.get(url)?.byteLength ?? null]));
    for (const i of issues) staged.set(i.identifier, stagedLinearIssueOf(i, { timeZone: 'Europe/Sofia' }, sizes));
});

const mapping = LinearMappingSchema.parse({
    version: 1,
    kind: 'linear',
    target: { kind: 'new', teamId: 'team1', name: 'Alpine', keyPrefix: 'ALP' },
    statuses: { [STATE.doing]: 'sGo', [STATE.done]: 'sDone', [STATE.duplicate]: 'sOff' },
    defaultTypeId: 'tTask',
});
const ctx = (over: Partial<IssuePlanContext> = {}): IssuePlanContext => ({
    states: new Map([
        ['sTodo', { category: 'UNSTARTED' }],
        ['sGo', { category: 'STARTED' }],
        ['sDone', { category: 'DONE' }],
        ['sOff', { category: 'CANCELLED' }],
    ]) as IssuePlanContext['states'],
    defaultStateId: 'sTodo',
    typeIds: new Set(['tTask']),
    estimateUnit: 'POINTS',
    people: new Map([['linear:u1', 'user-ana']]) as unknown as IssuePlanContext['people'],
    customFields: new Map(),
    fieldSets: new Map(),
    cycleSprints: new Set(['cy12']),
    projectKey: null,
    ...over,
});
const planOf = (key: string, over: Partial<IssuePlanContext> = {}) => {
    const plan = planIssue(staged.get(key)!, mapping, ctx(over), LINEAR_WORDS);
    if (!plan.ok) throw new Error(plan.code);
    return plan.item;
};

describe('a Linear issue, planned', () => {
    it('keeps its state, priority, estimate, dates, cycle, project and labels', () => {
        expect(planOf('ALP-1')).toMatchObject({
            title: 'Design the pump',
            stateId: 'sGo',
            typeId: 'tTask',
            priority: 'URGENT',
            assigneeId: 'user-ana',
            estimate: 3,
            dueDate: '2030-02-01',
            cycleRef: 'cy12',
            milestoneRef: 'pr1',
            labels: ['bug', 'Area: API', 'Milestone: Beta'],
        });
        expect(planOf('ALP-1').startedAt?.toISOString()).toBe('2026-01-03T09:00:00.000Z');
        expect([planOf('ALP-2').priority, planOf('ALP-3').priority]).toEqual(['LOW', 'NONE']);
        expect([planOf('ALP-3').category, planOf('ALP-3').completedAt?.toISOString(), planOf('ALP-4').category]).toEqual(['DONE', '2026-01-12T09:00:00.000Z', 'CANCELLED']);
    });

    it('makes a label of a cycle that becomes none, an unnamed one by its number alone', () => {
        expect(planOf('ALP-3').labels).toEqual(['Cycle: Winter']);
        expect(planOf('ALP-1', { cycleSprints: new Set() }).labels).toContain('Cycle 12');
    });

    it("reads a cycle's days in the team's zone, its last the day before the next begins", () => {
        const [cycle] = staged.get('ALP-3')!.sprints;
        // 22:00 UTC is midnight in Sofia: from the 2nd to the 8th, seven days.
        expect([cycle!.startDate, cycle!.endDate]).toEqual(['2026-01-02', '2026-01-08']);
    });

    it('converts its Markdown, and names an image and a file instead of linking to them', () => {
        const doc = JSON.stringify(planOf('ALP-1').descriptionDoc);
        expect(['"heading"', '"bold"', '"bulletList"', '[image: diagram.png]', 'https://example.com/d'].map((s) => doc.includes(s))).toEqual([true, true, true, true, true]);
        expect(doc).not.toContain('uploads.linear.app');
        expect(JSON.stringify(planOf('ALP-2').comments[0]!.doc)).toContain('[file: server.log]');
    });

    it('orders comments oldest first, quotes the passage one is about, and takes an integration as a name only', () => {
        const { comments } = planOf('ALP-1');
        expect(comments.map((c) => c.sourceEntityId).slice(0, 2)).toEqual(['comment:c1', 'comment:c2']);
        expect(comments.slice(-3).map((c) => [c.authorName, c.authorUserId])).toEqual([
            ['GitHub', null],
            ['Zoe', null],
            ['Ben', null],
        ]);
        expect(JSON.stringify(comments.at(-1)!.doc)).toContain('"blockquote"');
        expect([...new Set(issuePeople(LINEAR_WORDS, staged.get('ALP-1')!).map((p) => p.id))]).toEqual(['linear:u1', 'linear:u2']);
        // An app assigned an issue is nobody to match, and the item is nobody's.
        expect([issuePeople(LINEAR_WORDS, staged.get('ALP-4')!), planOf('ALP-4').assigneeId]).toEqual([[], null]);
    });

    it('keeps its history field by field, oldest first, and the keys it had before', () => {
        expect(planOf('ALP-1').changes!.map((c) => [c.field, c.from, c.to, c.who])).toEqual([
            ['priority', 'none', 'urgent', 'GitHub'],
            ['description', null, null, 'GitHub'],
            ['status', 'Todo', 'In Progress', 'Ana'],
            ['labels', null, 'bug', 'Ana'],
        ]);
        expect(planOf('ALP-3').changes!.map((c) => [c.field, c.from, c.to])).toEqual([['key', 'OLD-7', 'ALP-3']]);
    });

    it('takes Blocks and the rest by the mapping, and leaves what Linear only guessed similar', () => {
        const { relations, ignored } = issueRelationsOf(staged.get('ALP-3')!, mapping);
        expect(relations.map((r) => [r.linkId, r.type, r.fromIssueId, r.toIssueId])).toEqual([
            ['rel2', 'BLOCKS', 'iALP3', 'iALP2'],
            ['rel3', 'RELATES', 'iALP3', 'iALP4'],
            ['rel1', 'BLOCKS', 'iALP2', 'iALP3'],
        ]);
        expect([ignored, stagedTitle(relations[0]!)]).toEqual([['rel4'], 'Blocks: ALP-3 → ALP-2']);
    });

    it('stages each file its text names, with its size, or as one Linear does not give', () => {
        const [image] = issueAttachmentsOf(staged.get('ALP-1')!);
        expect(image).toMatchObject({ fileName: 'diagram.png', size: 20, url: FILES.image });
        expect(issueAttachmentsOf(staged.get('ALP-6')!).map((a) => [a.fileName, a.size, a.unavailable ?? false])).toEqual([
            ['notes', 0, true],
            ['file', 0, false],
        ]);
    });

    it('finds a file once however a text names it, and nothing on another host', () => {
        const text = `[a.txt](${FILES.log}) then ${FILES.log} and <${FILES.image}>, [x](https://uploads.linear.app.evil.test/y)`;
        expect(linearFilesIn([text])).toEqual([
            { url: FILES.log, name: 'a.txt' },
            { url: FILES.image, name: 'file' },
        ]);
        expect(linearFilesOf({ description: null, comments: [] })).toEqual([]);
    });
});

describe("a Linear team's mapping", () => {
    const states = [
        { id: 'b', name: 'Backlog', category: 'BACKLOG' },
        { id: 't', name: 'To do', category: 'UNSTARTED' },
        { id: 'g', name: 'In progress', category: 'STARTED' },
        { id: 'd', name: 'Done', category: 'DONE' },
        { id: 'c', name: 'Cancelled', category: 'CANCELLED' },
    ];
    const status = (name: string, type: string) => ({ id: name, name, type });

    it('is suggested by name, else by what the type means', () => {
        const all = [status('Triage', 'triage'), status('Icebox', 'backlog'), status('Todo', 'unstarted'), status('in PROGRESS', 'completed'), status('Shipped', 'completed'), status('Canceled', 'canceled'), status('Duplicate', 'duplicate')];
        expect(suggestLinearStatuses(all, states)).toEqual({ Triage: 'b', Icebox: 'b', Todo: 't', 'in PROGRESS': 'g', Shipped: 'd', Canceled: 'c', Duplicate: 'c' });
    });

    it('takes a duplicate as Relates and a guess as nothing unless told, and maps no type or priority', () => {
        expect(mapping.links).toEqual({ blocks: 'BLOCKS', related: 'RELATES', duplicate: 'RELATES', similar: 'ignore' });
        expect([LinearMappingSchema.safeParse({ ...mapping, types: { a: 'b' } }).success, LinearMappingSchema.safeParse({ ...mapping, links: { ...mapping.links, invented: 'BLOCKS' } }).success]).toEqual([false, false]);
    });
});
