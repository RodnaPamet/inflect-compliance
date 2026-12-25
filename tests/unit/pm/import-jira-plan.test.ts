/**
 * A Jira issue as the import stages it, and its plan, pure (Islestone module
 * A39d; Islestone's `tests/unit/import/jira-plan.test.ts`, sub-phase 5.5b, same
 * licensor; its owner decisions 726, 728 to 731 and 738). The mapping's
 * suggestions are `import-jira-mapping.test.ts`.
 */
import type { JiraIssue } from '@/app-layer/integrations/providers/pm-import/jira';
import {
    chooseSprintCycles,
    closesBlocksCycle,
    jiraAttachmentsOf,
    jiraIdentity,
    jiraPeople,
    jiraPersonId,
    jiraRelationsOf,
    planJiraIssue,
    stagedIssueOf,
    type JiraPlanContext,
    type JiraStagedIssue,
} from '@/app-layer/usecases/pm/import-jira-plan';
import { JiraMappingSchema, suggestJiraPriorities, type JiraMapping } from '@/lib/pm/import/jira-mapping';
import { resolveFieldSet } from '@/lib/pm/work-items/field-sets';

import { buildJiraSite, FIELD, LINK } from '../../fixtures/pm-import/jira-site';

const site = buildJiraSite(200, { emails: ['ana@example.com', 'ben@example.com', 'cleo@example.com'] });
const fields = { sprint: FIELD.sprint, storyPoints: FIELD.storyPoints, startDate: FIELD.startDate };

/** The fixture's issue `n`, staged as the dry run stages it. */
function staged(n: number, patch: Partial<JiraIssue['fields']> = {}): JiraStagedIssue {
    const raw = site.issues[n - 1]!;
    const issue = { ...raw, fields: { ...raw.fields, ...patch } } as unknown as JiraIssue;
    const comments = site.comments.get(raw.id)!;
    // The reader's own words for a change: `from` and `to`.
    const histories = (site.histories.get(raw.id) ?? []).map((h) => ({ ...h, items: h.items.map((i) => ({ field: i.field, from: i.fromString, to: i.toString })) }));
    return stagedIssueOf(issue, fields, { comments: comments as never, total: comments.length }, histories as never);
}

const mapping: JiraMapping = JiraMappingSchema.parse({
    version: 1,
    kind: 'jira',
    target: { kind: 'new', teamId: 'team1', name: 'Alpine', keyPrefix: 'ALP' },
    statuses: { '10001': 'sTodo', '3': 'sGo', '10002': 'sDone', '10003': 'sDone' },
    types: { '10001': 'tTask' },
    defaultTypeId: 'tOther',
    priorities: suggestJiraPriorities(['Highest', 'High', 'Medium', 'Low', 'Lowest']),
    links: { [LINK.blocks]: 'BLOCKS', [LINK.relates]: 'RELATES', [LINK.duplicate]: 'RELATES', [LINK.cloners]: 'ignore' },
});

function ctx(over: Partial<JiraPlanContext> = {}): JiraPlanContext {
    return {
        states: new Map([
            ['sTodo', { category: 'UNSTARTED' }],
            ['sGo', { category: 'STARTED' }],
            ['sDone', { category: 'DONE' }],
        ]),
        defaultStateId: 'sTodo',
        typeIds: new Set(['tTask', 'tOther']),
        estimateUnit: 'POINTS',
        people: new Map([
            [jiraPersonId(site.people[0]!.accountId), 'user-ana'],
            [jiraPersonId(site.people[1]!.accountId), 'user-ben'],
        ]),
        customFields: new Map(),
        fieldSets: new Map(),
        cycleSprints: new Set(['2']),
        projectKey: 'ALP',
        ...over,
    };
}

describe('stagedIssueOf and the identity', () => {
    it('reads an issue as the import keeps it: dates, people, sprints, estimate, links both ways, attachments', () => {
        const s = staged(16);
        expect(s).toMatchObject({ kind: 'issue', issueId: '10016', key: 'ALP-16', typeId: '10001', statusId: '3', priority: 'High', parentId: '10001' });
        expect(s.sprints.map((x) => [x.id, x.startDate, x.endDate])).toEqual([
            ['1', '2025-01-06', '2025-01-19'],
            ['2', '2099-01-05', '2099-01-18'],
        ]);
        expect(s.versions.map((v) => v.name)).toEqual(['v2.0', 'v1.0']);
        // ALP-2 blocks ALP-3: on ALP-3 the link is inward, and read as "from 2 to 3".
        expect(staged(3).links).toEqual(expect.arrayContaining([{ id: '23', typeId: LINK.blocks, fromIssueId: '10002', toIssueId: '10003' }]));
        expect(staged(200).attachments).toEqual([{ id: '3200', filename: 'notes 200.txt', size: site.files.get('3200')!.byteLength, mimeType: 'text/plain' }]);
        // A person with no visible address has none.
        expect(staged(4).assignee).toEqual({ accountId: site.people[4]!.accountId, name: 'Eve Elm', email: null });
    });

    it('names an issue by its id and key, its parent by id; the people are its assignee and comment authors', () => {
        const s = staged(8);
        expect(jiraIdentity(s)).toEqual({ sourceEntityId: 'id:10008', sourceKey: 'ALP-8', keyNumber: 8, keyPrefix: 'ALP', parentRef: '10001', names: ['id:10008', 'key:ALP-8'] });
        // No assignee (ALP-8); its two comments by Cleo and Dan.
        expect(jiraPeople(s).map((p) => p.written)).toEqual(['Cleo Cedar', 'Dan Dove']);
    });
});

describe('planJiraIssue', () => {
    it('plans the mapped status, type and priority, the person decided, labels, the cycle and the milestone', () => {
        const plan = planJiraIssue(staged(16), mapping, ctx());
        expect(plan.ok).toBe(true);
        if (!plan.ok) return;
        expect(plan.item).toMatchObject({ title: expect.stringContaining('16'), typeId: 'tTask', stateId: 'sGo', priority: 'HIGH', cycleRef: '2', milestoneRef: '10100' });
        // Sprint 1 is not a cycle: a label. v2.0 is not the first version: a label.
        expect(plan.item.labels).toEqual(['Sprint: Sprint 1', 'Version: v2.0']);
        expect(plan.item.descriptionDoc).not.toBeNull();
        expect(plan.item.changes!.map((c) => [c.field, c.to])).toEqual([['status', 'In Progress']]);
    });

    it('a label repeated in another case is one label; components are labels', () => {
        const plan = planJiraIssue(staged(90), mapping, ctx());
        expect(plan.ok && plan.item.labels.slice(0, 3)).toEqual(['ui', 'Backend', 'API']);
    });

    it('refuses an issue of another project, no summary, a start after the due date, an unknown type', () => {
        expect(planJiraIssue({ ...staged(1), key: 'OTH-1' }, mapping, ctx())).toEqual({ ok: false, code: 'OUTSIDE_PROJECT' });
        expect(planJiraIssue(staged(1, { summary: '  ' }), mapping, ctx())).toEqual({ ok: false, code: 'TITLE_MISSING' });
        expect(planJiraIssue(staged(1, { duedate: '2026-01-01', [FIELD.startDate]: '2026-02-01' } as never), mapping, ctx())).toEqual({ ok: false, code: 'START_AFTER_DUE' });
        expect(planJiraIssue(staged(1), mapping, ctx({ typeIds: new Set(['tTask']) }))).toEqual({ ok: false, code: 'VALUE_INVALID' });
    });

    it('points: whole story points only; hours: the original estimate in minutes; neither on a team that does not estimate', () => {
        const odd = planJiraIssue(staged(3), mapping, ctx());
        expect(odd.ok && odd.item.estimate).toBe(3);
        const fractional = planJiraIssue(staged(10), mapping, ctx());
        expect(fractional.ok && fractional.item.estimate).toBeNull();
        const hours = planJiraIssue(staged(3), mapping, ctx({ estimateUnit: 'HOURS' }));
        expect(hours.ok && hours.item.estimate).toBe(240);
        const none = planJiraIssue(staged(3), mapping, ctx({ estimateUnit: null }));
        expect(none.ok && none.item.estimate).toBeNull();
    });

    it('an open item missing a required field is FIELD_SET_UNMET (decision 738); a closed one is written', () => {
        const required = resolveFieldSet([{ typeId: 'tTask', projectId: null, builtInField: 'dueDate', customFieldId: null, requirement: 'REQUIRED' }], 'tTask');
        const fieldSets = new Map([['tTask', { set: required, names: new Map<string, string>() }]]);
        expect(planJiraIssue(staged(2), mapping, ctx({ fieldSets }))).toEqual({ ok: false, code: 'FIELD_SET_UNMET' });
        const done = planJiraIssue(staged(5), mapping, ctx({ fieldSets }));
        expect(done.ok).toBe(true);
    });

    it('the same issue plans the same hash; a changed summary another', () => {
        const a = planJiraIssue(staged(2), mapping, ctx());
        const b = planJiraIssue(staged(2), mapping, ctx());
        const c = planJiraIssue(staged(2, { summary: 'Changed' }), mapping, ctx());
        expect(a.ok && b.ok && a.item.contentHash === b.item.contentHash).toBe(true);
        expect(a.ok && c.ok && a.item.contentHash !== c.item.contentHash).toBe(true);
    });
});

describe('relations, attachments and cycles', () => {
    it('Blocks and Relates by the mapping; an ignored link named by its id', () => {
        const s = staged(150);
        const out = jiraRelationsOf(s, mapping);
        expect(out.relations.map((r) => r.type)).toEqual(['RELATES']);
        expect(out.ignored).toEqual(['7150']);
        expect(jiraAttachmentsOf(staged(200))[0]).toMatchObject({ kind: 'attachment', attachmentId: '3200', issueId: '10200' });
    });

    it('closesBlocksCycle finds a path back, and a self link', () => {
        const edges = new Map([
            ['a', ['b']],
            ['b', ['c']],
        ]);
        expect(closesBlocksCycle(edges, 'c', 'a')).toBe(true);
        expect(closesBlocksCycle(edges, 'a', 'c')).toBe(false);
        expect(closesBlocksCycle(edges, 'x', 'x')).toBe(true);
    });

    it('a sprint becomes a cycle only with both dates, ending today or later, short enough and overlapping nothing', () => {
        const sprint = (id: string, startDate: string | null, endDate: string | null) => ({ id, name: `S${id}`, state: 'future', startDate, endDate });
        const chosen = chooseSprintCycles(
            [sprint('1', '2025-01-01', '2025-01-14'), sprint('2', '2099-01-01', '2099-01-14'), sprint('3', '2099-01-10', '2099-01-20'), sprint('4', null, '2099-02-01'), sprint('5', '2099-03-01', '2099-12-31'), sprint('6', '2099-02-01', '2099-02-10')],
            [{ startsOn: '2099-02-05', endsOn: '2099-02-06' }],
            '2026-06-01',
            112,
        );
        expect(chosen.map((c) => c.sprintId)).toEqual(['2']);
    });
});
