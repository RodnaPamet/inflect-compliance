/**
 * A Jira import's mapping and its suggestions, and a site's address (Islestone
 * module A39c; Islestone's `tests/unit/import/jira-plan.test.ts`, sub-phase 5.5b,
 * same licensor; its owner decisions 720, 723, 726 and 727).
 */
import { JiraMappingSchema, suggestJiraLinks, suggestJiraPriorities, suggestJiraStatuses, suggestJiraTypes } from '@/lib/pm/import/jira-mapping';
import { jiraIssueUrl, normaliseJiraSite } from '@/lib/pm/import/jira-site';

import { buildJiraSite, LINK } from '../../fixtures/pm-import/jira-site';

const site = buildJiraSite(10, { emails: ['ana@example.com'] });
const MAPPING = { version: 1, kind: 'jira', target: { kind: 'new', teamId: 'team1', name: 'Alpine', keyPrefix: 'ALP' }, statuses: { '10001': 'sTodo' }, types: {}, defaultTypeId: 'tOther', priorities: { highest: 'URGENT' }, links: { [LINK.blocks]: 'BLOCKS' } };

describe('the mapping suggestions', () => {
    it('statuses by name, else by category (new to Unstarted, done to Done)', () => {
        const states = [
            { id: 'b', name: 'Backlog', category: 'BACKLOG' },
            { id: 't', name: 'Todo', category: 'UNSTARTED' },
            { id: 'p', name: 'In Progress', category: 'STARTED' },
            { id: 'd', name: 'Done', category: 'DONE' },
            { id: 'c', name: 'Cancelled', category: 'CANCELLED' },
        ];
        const cat = site.issueTypes[0]!.statuses.map((s) => ({ id: s.id, name: s.name, category: s.statusCategory.key as 'new' }));
        expect(suggestJiraStatuses(cat, states)).toEqual({ '10001': 't', '3': 'p', '10002': 'd', '10003': 'd' });
        // Backlog only when there is no Unstarted, and never Cancelled for a done status.
        expect(suggestJiraStatuses(cat, [states[0]!, states[4]!])).toEqual({ '10001': 'b' });
    });

    it('types by name without regard to case; links Blocks to Blocks and the rest Relates; priorities by their words', () => {
        expect(suggestJiraTypes(site.issueTypes, [{ id: 'x', name: 'task' }])).toEqual({ '10001': 'x' });
        expect(suggestJiraLinks(site.linkTypes)).toEqual({ [LINK.blocks]: 'BLOCKS', [LINK.cloners]: 'RELATES', [LINK.duplicate]: 'RELATES', [LINK.relates]: 'RELATES' });
        expect(suggestJiraPriorities(['Highest', 'Minor', 'Odd'])).toEqual({ highest: 'URGENT', minor: 'LOW', odd: 'NONE' });
    });

    it('the mapping schema refuses an unknown key and a link target outside its three', () => {
        expect(JiraMappingSchema.safeParse(MAPPING).success).toBe(true);
        expect(JiraMappingSchema.safeParse({ ...MAPPING, extra: 1 }).success).toBe(false);
        expect(JiraMappingSchema.safeParse({ ...MAPPING, links: { x: 'DUPLICATES' } }).success).toBe(false);
    });
});

describe("a Jira Cloud site's address", () => {
    it('is the host of what a person typed, and only an atlassian.net site', () => {
        expect(['alpine.atlassian.net', ' Alpine.Atlassian.net/ ', 'https://alpine.atlassian.net/jira/software/projects/ALP/boards/1'].map(normaliseJiraSite)).toEqual(Array(3).fill('alpine.atlassian.net'));
        for (const raw of ['', 'jira.example.com', 'http://alpine.atlassian.net', 'https://alpine.atlassian.net:8443', 'https://a:b@alpine.atlassian.net', 'alpine.atlassian.net.evil.test', 'a.b.atlassian.net', '-a.atlassian.net', '169.254.169.254', 'https://[::1]/', 'x'.repeat(300)]) {
            expect([raw, normaliseJiraSite(raw)]).toEqual([raw, null]);
        }
    });

    it("gives an issue's address on that site, or none for what is not a site or a key", () => {
        expect(jiraIssueUrl('alpine.atlassian.net', 'ALP-12')).toBe('https://alpine.atlassian.net/browse/ALP-12');
        expect([jiraIssueUrl('evil.test', 'ALP-12'), jiraIssueUrl('alpine.atlassian.net', 'ALP-0'), jiraIssueUrl('alpine.atlassian.net', 'ALP-1/../x')]).toEqual([null, null, null]);
    });
});
