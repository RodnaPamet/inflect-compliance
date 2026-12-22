/**
 * A Linear workspace as its GraphQL API answers it (Islestone module A40a), in the
 * shapes Linear publishes (`linear.app/developers`, its schema, read 2026-12-22):
 * written for these tests, no real workspace's. `ALP` is the team an import reads;
 * `buildLinearWorkspace` gives it `issues` issues, the first of which hold each
 * case, the rest being plain ones.
 */
export interface LinearFixtureUser {
    id: string;
    name: string;
    email: string;
    app: boolean;
}

type Row = Record<string, unknown>;
export type LinearFixtureIssue = Row & { id: string; identifier: string; trashed: boolean | null; archivedAt: string | null; team: { id: string } };

export interface LinearFixture {
    apiKey: string;
    organization: { id: string; name: string; urlKey: string };
    teams: Array<Row & { id: string; key: string; name: string }>;
    initiatives: Array<{ id: string }>;
    issues: LinearFixtureIssue[];
    users: LinearFixtureUser[];
    /** The bytes behind each file address; an address that is missing is a file no longer there. */
    files: Map<string, Uint8Array>;
}

export const FILES = {
    image: 'https://uploads.linear.app/org1/aaaa/diagram',
    log: 'https://uploads.linear.app/org1/bbbb/log',
    gone: 'https://uploads.linear.app/org1/cccc/gone',
    empty: 'https://uploads.linear.app/org1/dddd/empty',
} as const;
export const STATE = { triage: 'st-triage', backlog: 'st-backlog', todo: 'st-todo', doing: 'st-doing', done: 'st-done', canceled: 'st-canceled', duplicate: 'st-duplicate', old: 'st-old' } as const;

const at = (day: number, hour = 9) => new Date(Date.UTC(2026, 0, day, hour)).toISOString();
/** An instant `days` from today, at the hour a team in Sofia begins its week in winter. */
const sofiaMidnight = (days: number) => {
    const d = new Date(Date.now() + days * 86_400_000);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 22)).toISOString();
};

export function buildLinearWorkspace(count = 45, emails: readonly string[] = ['ana@example.com', 'ben@example.com']): LinearFixture {
    const user = (n: number, name: string, app = false): LinearFixtureUser => ({ id: `u${n}`, name, email: emails[n - 1] ?? `u${n}@example.invalid`, app });
    const [ana, ben, bot] = [user(1, 'Ana'), user(2, 'Ben'), user(9, 'Triage helper', true)];
    const state = (id: string, name: string, type: string, position: number) => ({ id, name, type, position });
    const alp = { id: 'team-alp', key: 'ALP', name: 'Alpine' };
    const other = { id: 'team-oth', key: 'OTH', name: 'Other' };
    const states = [
        state(STATE.doing, 'In Progress', 'started', 3),
        state(STATE.triage, 'Triage', 'triage', 0),
        state(STATE.backlog, 'Icebox', 'backlog', 1),
        state(STATE.todo, 'Todo', 'unstarted', 2),
        state(STATE.done, 'Shipped', 'completed', 4),
        state(STATE.canceled, 'Canceled', 'canceled', 5),
        state(STATE.duplicate, 'Duplicate', 'duplicate', 6),
        state(STATE.old, 'Verified', 'completed', 7),
    ];
    const issue = (n: number, patch: Row = {}, team = alp): LinearFixtureIssue => ({
        id: `i${team.key}${n}`,
        identifier: `${team.key}-${n}`,
        title: `Issue ${n}`,
        description: null,
        priority: 0,
        estimate: null,
        dueDate: null,
        createdAt: at(1 + (n % 28), n % 24),
        startedAt: null,
        completedAt: null,
        canceledAt: null,
        addedToTeamAt: null,
        trashed: null,
        archivedAt: null,
        previousIdentifiers: [],
        state: { id: STATE.todo },
        assignee: null,
        parent: null,
        cycle: null,
        project: null,
        projectMilestone: null,
        reactions: [],
        labels: [],
        comments: [],
        relations: [],
        inverseRelations: [],
        attachments: [],
        history: [],
        team,
        ...patch,
    });
    const comment = (id: string, day: number, body: string, who: Row = {}) => ({ id, body, quotedText: null, createdAt: at(day), user: null, externalUser: null, botActor: null, ...who });
    const NO_CHANGE = Object.fromEntries(
        ['Title', 'Priority', 'Estimate', 'DueDate', 'State', 'Assignee', 'Cycle', 'Project', 'ProjectMilestone', 'Parent', 'Team'].flatMap((f) => [
            [`from${f}`, null],
            [`to${f}`, null],
        ]),
    );
    const change = (id: string, day: number, patch: Row) => ({ id, createdAt: at(day), actor: ana, botActor: null, updatedDescription: null, archived: null, addedLabels: null, removedLabels: null, ...NO_CHANGE, ...patch });

    const running = { id: 'cy12', number: 12, name: null, startsAt: sofiaMidnight(-4), endsAt: sofiaMidnight(3) };
    const past = { id: 'cy11', number: 11, name: 'Winter', startsAt: at(1, 22), endsAt: at(8, 22) };
    const project = { id: 'pr1', name: 'Launch', targetDate: '2030-03-01' };

    const issues = [
        issue(1, {
            title: 'Design the pump',
            description: `# Plan\n\nThe **pump** needs a [drawing](https://example.com/d).\n\n![diagram.png](${FILES.image})\n\n- one\n- two`,
            priority: 1,
            estimate: 3,
            dueDate: '2030-02-01',
            startedAt: at(3),
            state: { id: STATE.doing },
            assignee: ana,
            cycle: running,
            project,
            projectMilestone: { name: 'Beta' },
            labels: [
                { id: 'l1', name: 'bug', parent: null },
                { id: 'l2', name: 'API', parent: { name: 'Area' } },
            ],
            // Newest first, as Linear answers: twelve, so two are past the issues' page.
            comments: [
                comment('c12', 20, 'Agreed.', { quotedText: 'a drawing', user: ben }),
                comment('c11', 19, 'Seen from outside', { externalUser: { name: 'Zoe' } }),
                comment('c10', 18, 'Moved by a rule', { botActor: { name: 'GitHub' } }),
                ...Array.from({ length: 9 }, (_, k) => comment(`c${9 - k}`, 17 - k, `Comment ${9 - k}`, { user: ana })),
            ],
            reactions: [{ id: 'r1' }, { id: 'r2' }],
            attachments: [{ id: 'a1' }, { id: 'a2' }],
            history: [
                change('h2', 5, { fromState: { name: 'Todo' }, toState: { name: 'In Progress' }, removedLabels: [], addedLabels: [{ name: 'bug' }] }),
                change('h1', 4, { fromPriority: 0, toPriority: 1, updatedDescription: true, actor: null, botActor: { name: 'GitHub' } }),
            ],
        }),
        issue(2, { parent: { id: 'iALP1' }, priority: 4, comments: [comment('c20', 9, `The log: [server.log](${FILES.log})`, { user: ben })], relations: [{ id: 'rel1', type: 'blocks', relatedIssue: { id: 'iALP3', identifier: 'ALP-3' } }] }),
        issue(3, {
            state: { id: STATE.done },
            completedAt: at(12),
            cycle: past,
            previousIdentifiers: ['OLD-7'],
            addedToTeamAt: at(6),
            relations: [
                { id: 'rel2', type: 'blocks', relatedIssue: { id: 'iALP2', identifier: 'ALP-2' } },
                { id: 'rel3', type: 'related', relatedIssue: { id: 'iALP4', identifier: 'ALP-4' } },
                { id: 'rel4', type: 'similar', relatedIssue: { id: 'iALP5', identifier: 'ALP-5' } },
            ],
            inverseRelations: [{ id: 'rel1', type: 'blocks', issue: { id: 'iALP2', identifier: 'ALP-2' } }],
        }),
        issue(4, { state: { id: STATE.duplicate }, canceledAt: at(13), assignee: bot, relations: [{ id: 'rel5', type: 'duplicate', relatedIssue: { id: 'iALP5', identifier: 'ALP-5' } }] }),
        issue(5, { parent: { id: 'iOTH1' }, inverseRelations: [{ id: 'rel6', type: 'blocks', issue: { id: 'iOTH1', identifier: 'OTH-1' } }] }),
        issue(6, { description: `Lost: [notes](${FILES.gone}) and ![](${FILES.empty})`, state: { id: STATE.old }, completedAt: at(14), archivedAt: at(20) }),
        issue(7, { trashed: true, archivedAt: at(21) }),
        ...Array.from({ length: Math.max(0, count - 7) }, (_, k) => issue(8 + k, { priority: k % 5 })),
        issue(1, {}, other),
    ];
    return {
        apiKey: 'lin_api_fixture0000000000000000wxyz', // pragma: allowlist secret — a made-up key
        organization: { id: 'org1', name: 'Alpine Works', urlKey: 'alpine-works' },
        teams: [
            { ...alp, timezone: 'Europe/Sofia', states },
            { ...other, timezone: 'UTC', states: [] },
        ],
        initiatives: [{ id: 'in1' }, { id: 'in2' }],
        issues: issues.sort((a, b) => (String(a.createdAt) < String(b.createdAt) ? 1 : -1)),
        users: [ana, ben, bot],
        files: new Map([
            [FILES.image, new Uint8Array(Buffer.from('not really a picture'))],
            [FILES.log, new Uint8Array(Buffer.from('line 1\nline 2\n'))],
            [FILES.empty, new Uint8Array()],
        ]),
    };
}
