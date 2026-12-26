/**
 * A Jira Cloud site, generated deterministically (Islestone module A39c;
 * Islestone's `tests/fixtures/import/jira-site.ts`, sub-phase 5.5b, same
 * licensor): issues with epics, sub-tasks, links, a blocks chain, comments in ADF,
 * changelogs, attachments, and people with and without a visible address.
 *
 * The generator holds no clock: dates are fixed, the sprint that becomes a cycle
 * lies in 2099. Served by `tests/helpers/pm-fake-jira.ts` at `safeFetch`.
 */

export interface JiraFixturePerson {
    accountId: string;
    displayName: string;
    /** Jira shows it only when the person's profile allows. */
    emailAddress?: string;
    accountType: 'atlassian' | 'app';
}

export interface JiraFixtureIssue {
    id: string;
    key: string;
    fields: Record<string, unknown>;
}

export interface JiraFixtureSite {
    site: string;
    cloudId: string;
    email: string;
    token: string;
    project: { id: string; key: string; name: string };
    otherProject: { id: string; key: string; name: string };
    issueTypes: Array<{ id: string; name: string; subtask: boolean; statuses: Array<{ id: string; name: string; statusCategory: { key: string } }> }>;
    priorities: Array<{ id: string; name: string }>;
    linkTypes: Array<{ id: string; name: string; inward: string; outward: string }>;
    fields: Array<{ id: string; name: string; custom: boolean; schema?: { custom?: string; type?: string } }>;
    versions: Array<{ id: string; name: string; releaseDate?: string; archived?: boolean }>;
    people: JiraFixturePerson[];
    issues: JiraFixtureIssue[];
    /** Every comment of an issue (the search embeds at most `EMBEDDED_COMMENTS`). */
    comments: Map<string, Array<{ id: string; author: JiraFixturePerson; body: unknown; created: string }>>;
    histories: Map<string, Array<{ id: string; author: JiraFixturePerson | null; created: string; items: Array<{ field: string; fromString: string | null; toString: string | null }> }>>;
    /** Attachment id → its bytes. */
    files: Map<string, Uint8Array>;
}

/** Comments the search carries on an issue; the rest are read through the comment route. */
export const EMBEDDED_COMMENTS = 20;

export const STATUS = {
    todo: { id: '10001', name: 'To Do', statusCategory: { key: 'new' } },
    progress: { id: '3', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
    done: { id: '10002', name: 'Done', statusCategory: { key: 'done' } },
    wontDo: { id: '10003', name: "Won't Do", statusCategory: { key: 'done' } },
} as const;

export const TYPE = { epic: '10000', task: '10001', bug: '10002', subtask: '10003' } as const;
export const LINK = { blocks: '10000', cloners: '10001', duplicate: '10002', relates: '10003' } as const;
export const FIELD = { sprint: 'customfield_10020', storyPoints: 'customfield_10016', startDate: 'customfield_10015' } as const;
/** Custom fields an import does not bring: two that people fill in, and the backlog's rank, which Jira does. */
export const LEFT_FIELD = { severity: 'customfield_10031', customer: 'customfield_10032', rank: 'customfield_10019' } as const;

/** `JIRA_FIXTURE_ISSUES`: unset is 2,000; else a whole number from 200 to 50,000. */
export function jiraFixtureSize(raw: string | undefined): number {
    if (raw === undefined || raw === '') return 2_000;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 200 || n > 50_000) throw new Error(`JIRA_FIXTURE_ISSUES must be a whole number from 200 to 50,000, not "${raw}"`);
    return n;
}

// ─── The rules, one place ──────────────────────────────────────────────────

const isEpic = (i: number) => i % 25 === 1;
/** A sub-task of the issue before it (never of an epic or another sub-task). */
const isSubtask = (i: number) => i % 7 === 0 && !isEpic(i) && !isEpic(i - 1);
const typeOf = (i: number) => (isEpic(i) ? TYPE.epic : isSubtask(i) ? TYPE.subtask : i % 3 === 0 ? TYPE.bug : TYPE.task);
const epicOf = (i: number) => 25 * Math.floor((i - 1) / 25) + 1;
/** A task or bug under its group's epic. */
const underEpic = (i: number) => !isEpic(i) && !isSubtask(i) && i % 4 === 0;
const parentOf = (i: number): number | null => (isSubtask(i) ? i - 1 : underEpic(i) ? epicOf(i) : null);
/** No summary: refused `TITLE_MISSING`. */
const noTitle = (i: number) => i % 500 === 0;
/** A start after the due date: refused `START_AFTER_DUE` (when it has a title). */
const startAfterDue = (i: number) => i % 997 === 0 && !noTitle(i);
const refusedIssue = (i: number) => noTitle(i) || startAfterDue(i);
const statusOf = (i: number) => (i % 5 === 0 ? STATUS.done : i % 5 === 1 ? STATUS.progress : i % 5 === 4 ? STATUS.wontDo : STATUS.todo);
const commentCount = (i: number) => (i % 97 === 0 ? 25 : i % 4 === 0 ? 2 : 0);
const hasAttachment = (i: number) => i % 200 === 0;
const storyPointsOf = (i: number) => (i % 2 === 1 ? i % 8 : i % 10 === 0 ? 2.5 : null);
const estimateSecondsOf = (i: number) => (i % 3 === 0 ? 3_600 * ((i % 8) + 1) : null);
/** The blocks chain ALP-1 → ALP-2 → … → ALP-31, and ALP-31 → ALP-1 closing it. */
const CHAIN = 31;

/** What the fixture holds and what an import of it with the suggested mapping does, derived from its size. */
export function expectedJira(n: number) {
    let refused = 0;
    let titleMissing = 0;
    let startAfter = 0;
    let comments = 0;
    let commentsOnWritten = 0;
    let attachments = 0;
    let attachmentsOnWritten = 0;
    let parentRefused = 0;
    let worklogs = 0;
    let votes = 0;
    let changes = 0;
    /** What the import does not bring, however the mapping is made. */
    const left = { reporters: n, watchers: 0, affectedVersions: 0, environments: 0, severity: 0, customer: 0 };
    /** Written issues with an estimate, on a team that has no unit for it. */
    let estimates = 0;
    for (let i = 1; i <= n; i++) {
        if (i % 5 === 0) left.watchers += 2;
        if (i % 20 === 0) left.affectedVersions++;
        if (i % 25 === 0) left.environments++;
        if (i % 4 === 0) left.severity++;
        if (i % 30 === 0) left.customer++;
        if (!refusedIssue(i) && (storyPointsOf(i) !== null || estimateSecondsOf(i) !== null)) estimates++;
        if (noTitle(i)) titleMissing++;
        else if (startAfterDue(i)) startAfter++;
        if (refusedIssue(i)) refused++;
        comments += commentCount(i);
        if (!refusedIssue(i)) commentsOnWritten += commentCount(i);
        if (hasAttachment(i)) {
            attachments++;
            if (!refusedIssue(i)) attachmentsOnWritten++;
        }
        const p = parentOf(i);
        if (!refusedIssue(i) && p !== null && p <= n && refusedIssue(p)) parentRefused++;
        if (i % 13 === 0) worklogs += 2;
        if (i % 17 === 0) votes += 1;
        if (!refusedIssue(i)) changes += historyItems(i);
    }
    // Links, as the import reads them (each once by its id).
    let blocks = 0;
    let relates = 0;
    let linkEndRefused = 0;
    const end = (a: number, b: number, kind: 'blocks' | 'relates') => {
        if (refusedIssue(a) || refusedIssue(b)) linkEndRefused++;
        else if (kind === 'blocks') blocks++;
        else relates++;
    };
    for (let i = 2; i <= Math.min(CHAIN, n); i++) end(i - 1, i, 'blocks');
    const wouldCycle = n >= CHAIN ? 1 : 0;
    let cloners = 0;
    for (let i = 1; i <= n; i++) {
        if (i % 50 === 0) end(i, i - 1, 'relates');
        if (i % 100 === 0) end(i, i - 2, 'relates'); // Duplicate, read as Relates
        if (i % 150 === 0) cloners++;
    }
    return {
        issues: n,
        refused,
        refusedByCode: { ...(titleMissing ? { TITLE_MISSING: titleMissing } : {}), ...(startAfter ? { START_AFTER_DUE: startAfter } : {}) },
        written: n - refused,
        comments,
        commentsOnWritten,
        commentsBeyond: 0,
        attachments,
        attachmentsOnWritten,
        parentRefused,
        worklogs,
        votes,
        changes,
        left,
        estimates,
        relations: { BLOCKS: blocks, RELATES: relates },
        linkRefused: { LINK_END_NOT_IMPORTED: linkEndRefused, WOULD_CYCLE: wouldCycle, LINK_OUTSIDE_IMPORT: 1 },
        /** Cloners links when the mapping ignores them. */
        cloners,
        /** Epics are the only issues every group has, so the label and milestone counts are read from the rows. */
    };
}

function historyItems(i: number): number {
    return 1 + (i % 10 === 0 ? 1 : 0);
}

// ─── Text ──────────────────────────────────────────────────────────────────

/** mulberry32, so the text varies by seed and nothing else. */
function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
}

const WORDS = ['alpine', 'ridge', 'valve', 'parser', 'ledger', 'harbour', 'signal', 'кирилица', 'проект', 'sensor', 'gateway', 'river'];

function sentence(r: () => number, words = 6): string {
    const out: string[] = [];
    for (let k = 0; k < words; k++) out.push(WORDS[Math.floor(r() * WORDS.length)]!);
    const s = out.join(' ');
    return s[0]!.toUpperCase() + s.slice(1) + '.';
}

const text = (t: string, marks?: unknown[]) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const para = (...content: unknown[]) => ({ type: 'paragraph', content });

/** An ADF description: paragraphs, marks, a link, lists, code, a panel, a mention, and now and then a table or media. */
function descriptionOf(i: number, r: () => number, people: JiraFixturePerson[]): unknown {
    const content: unknown[] = [para(text(`Issue ${i}: `, [{ type: 'strong' }]), text(sentence(r)), text(' See '), text('the guide', [{ type: 'link', attrs: { href: 'https://example.com/guide' } }]), text('.'))];
    if (i % 3 === 0) content.push({ type: 'bulletList', content: [{ type: 'listItem', content: [para(text(sentence(r, 3)))] }, { type: 'listItem', content: [para(text('second', [{ type: 'em' }]))] }] });
    if (i % 5 === 0) content.push({ type: 'codeBlock', attrs: { language: 'ts' }, content: [text('const x = 1;')] });
    if (i % 7 === 0) content.push({ type: 'panel', attrs: { panelType: 'info' }, content: [para(text(sentence(r, 4)))] });
    if (i % 11 === 0) content.push(para(text('Ask '), { type: 'mention', attrs: { id: people[i % people.length]!.accountId, text: `@${people[i % people.length]!.displayName}` } }, text(' about it.')));
    if (i % 13 === 0) content.push({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [para(text('Key'))] }, { type: 'tableHeader', content: [para(text('Value'))] }] }, { type: 'tableRow', content: [{ type: 'tableCell', content: [para(text('a'))] }, { type: 'tableCell', content: [para(text('1'))] }] }] });
    if (i % 17 === 0) content.push({ type: 'mediaSingle', content: [{ type: 'media', attrs: { type: 'file', id: `m-${i}`, alt: 'diagram.png' } }] });
    if (i % 19 === 0) content.push(para(text('javascript link', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])));
    return { version: 1, type: 'doc', content };
}

const iso = (base: number, hours: number) => new Date(base + hours * 3_600_000).toISOString().replace('Z', '+0000');
const BASE = Date.UTC(2025, 0, 1);

// ─── The site ──────────────────────────────────────────────────────────────

/** A site of `n` issues in project ALP; people's visible addresses from `emails` (by position, the first three people). */
export function buildJiraSite(n: number, options: { seed?: number; emails?: readonly string[] } = {}): JiraFixtureSite {
    const r = rng(options.seed ?? 7);
    const emails = options.emails ?? ['ana@example.test', 'ben@example.test', 'cleo@example.test'];
    const people: JiraFixturePerson[] = [
        { accountId: '5b10a2844c20165700ede21g', displayName: 'Ana Ash', emailAddress: emails[0], accountType: 'atlassian' },
        { accountId: '5b10a2844c20165700ede22h', displayName: 'Ben Birch', emailAddress: emails[1], accountType: 'atlassian' },
        { accountId: '5b10a2844c20165700ede23i', displayName: 'Cleo Cedar', emailAddress: emails[2], accountType: 'atlassian' },
        { accountId: '5b10a2844c20165700ede24j', displayName: 'Dan Dove', accountType: 'atlassian' },
        { accountId: '5b10a2844c20165700ede25k', displayName: 'Eve Elm', accountType: 'atlassian' },
        { accountId: '557058:automation-bot', displayName: 'Automation for Jira', accountType: 'app' },
    ];
    const statusesFor = (subtask: boolean) => [STATUS.todo, STATUS.progress, STATUS.done, ...(subtask ? [] : [STATUS.wontDo])];
    const issueTypes = [
        { id: TYPE.epic, name: 'Epic', subtask: false, statuses: statusesFor(false) },
        { id: TYPE.task, name: 'Task', subtask: false, statuses: statusesFor(false) },
        { id: TYPE.bug, name: 'Bug', subtask: false, statuses: statusesFor(false) },
        { id: TYPE.subtask, name: 'Sub-task', subtask: true, statuses: statusesFor(true) },
    ];
    const versions = [
        { id: '10100', name: 'v1.0', releaseDate: '2099-03-01' },
        { id: '10101', name: 'v2.0' },
        { id: '10102', name: 'v0.9', releaseDate: '2024-06-01', archived: true },
    ];
    const sprintOld = { id: 1, name: 'Sprint 1', state: 'closed', startDate: '2025-01-06T09:00:00.000Z', endDate: '2025-01-19T17:00:00.000Z' };
    const sprintFuture = { id: 2, name: 'Sprint 2', state: 'future', startDate: '2099-01-05T09:00:00.000Z', endDate: '2099-01-18T17:00:00.000Z' };
    const idOf = (i: number) => String(10_000 + i);
    const keyOf = (i: number) => `ALP-${i}`;
    const issues: JiraFixtureIssue[] = [];
    const comments: JiraFixtureSite['comments'] = new Map();
    const histories: JiraFixtureSite['histories'] = new Map();
    const files = new Map<string, Uint8Array>();

    // Links, both sides: an issue lists a link with the other end as inward or outward.
    const links = new Map<number, Array<Record<string, unknown>>>();
    const addLink = (id: string, type: string, from: number, to: number, toOther?: { id: string; key: string }) => {
        const t = { id: type };
        const fromList = links.get(from) ?? [];
        fromList.push({ id, type: t, outwardIssue: toOther ?? { id: idOf(to), key: keyOf(to) } });
        links.set(from, fromList);
        if (!toOther) {
            const toList = links.get(to) ?? [];
            toList.push({ id, type: t, inwardIssue: { id: idOf(from), key: keyOf(from) } });
            links.set(to, toList);
        }
    };
    for (let i = 2; i <= Math.min(CHAIN, n); i++) addLink(`2${i}`, LINK.blocks, i - 1, i);
    if (n >= CHAIN) addLink('39999', LINK.blocks, CHAIN, 1);
    for (let i = 1; i <= n; i++) {
        if (i % 50 === 0) addLink(`5${i}`, LINK.relates, i, i - 1);
        if (i % 100 === 0) addLink(`6${i}`, LINK.duplicate, i, i - 2);
        if (i % 150 === 0) addLink(`7${i}`, LINK.cloners, i, i - 3);
    }
    addLink('49999', LINK.blocks, 5, 0, { id: '99001', key: 'OTH-1' });

    for (let i = 1; i <= n; i++) {
        const id = idOf(i);
        const status = statusOf(i);
        const created = iso(BASE, i);
        const due = startAfterDue(i) ? '2026-01-01' : i % 3 === 0 ? `2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 27)).padStart(2, '0')}` : null;
        const start = startAfterDue(i) ? '2026-12-31' : i % 6 === 0 && due ? `${due.slice(0, 8)}01` : null;
        const fields: Record<string, unknown> = {
            summary: noTitle(i) ? '   ' : `${['Fix', 'Add', 'Plan', 'Check'][i % 4]} ${sentence(r, 4).slice(0, -1).toLowerCase()} ${i}`,
            description: i % 23 === 0 ? null : descriptionOf(i, r, people),
            issuetype: { id: typeOf(i), name: issueTypes.find((t) => t.id === typeOf(i))!.name, subtask: isSubtask(i) },
            status: { id: status.id, name: status.name, statusCategory: status.statusCategory },
            priority: i % 11 === 0 ? null : { name: ['Highest', 'High', 'Medium', 'Low', 'Lowest'][i % 5] },
            assignee: i % 3 === 2 ? null : people[i % people.length],
            reporter: people[(i + 1) % people.length],
            labels: i % 9 === 0 ? ['ui', 'Backend', 'backend'] : i % 6 === 0 ? ['backend'] : [],
            components: i % 10 === 0 ? [{ id: '200', name: 'API' }] : [],
            fixVersions: i % 16 === 0 ? [versions[1], versions[0]] : i % 8 === 0 ? [versions[0]] : [],
            parent: parentOf(i) !== null ? { id: idOf(parentOf(i)!), key: keyOf(parentOf(i)!) } : null,
            duedate: due,
            created,
            resolutiondate: status.statusCategory.key === 'done' ? iso(BASE, i + 48) : null,
            statuscategorychangedate: iso(BASE, i + 24),
            timeoriginalestimate: estimateSecondsOf(i),
            worklog: { total: i % 13 === 0 ? 2 : 0 },
            votes: { votes: i % 17 === 0 ? 1 : 0 },
            issuelinks: links.get(i) ?? [],
            attachment: hasAttachment(i) ? [{ id: `3${i}`, filename: `notes ${i}.txt`, size: 0, mimeType: 'text/plain', created }] : [],
            [FIELD.sprint]: i % 2 === 0 ? [sprintOld, sprintFuture] : i % 3 === 0 ? [sprintOld] : null,
            [FIELD.storyPoints]: storyPointsOf(i),
            watches: { watchCount: i % 5 === 0 ? 2 : 0, isWatching: false },
            versions: i % 20 === 0 ? [versions[0]] : [],
            environment: i % 25 === 0 ? { version: 1, type: 'doc', content: [para(text('The harbour pump'))] } : null,
            [LEFT_FIELD.severity]: i % 4 === 0 ? { id: '10200', value: 'Major' } : null,
            [LEFT_FIELD.customer]: i % 30 === 0 ? 'Harbour Ltd' : '',
            [LEFT_FIELD.rank]: `0|i${String(i).padStart(5, '0')}:`,
            [FIELD.startDate]: start,
        };
        if (hasAttachment(i)) {
            const bytes = new TextEncoder().encode(`Notes for ALP-${i}\n${sentence(r, 12)}\n`);
            files.set(`3${i}`, bytes);
            (fields.attachment as Array<{ size: number }>)[0]!.size = bytes.byteLength;
        }
        const list: Array<{ id: string; author: JiraFixturePerson; body: unknown; created: string }> = [];
        for (let c = 0; c < commentCount(i); c++) {
            list.push({ id: `${i}0${c}`, author: people[(i + c) % people.length]!, created: iso(BASE, i + 30 + c), body: { version: 1, type: 'doc', content: [para(text(`Comment ${c + 1} on ALP-${i}. `), text(sentence(r, 5)))] } });
        }
        comments.set(id, list);
        fields.comment = { comments: list.slice(0, EMBEDDED_COMMENTS), total: list.length, maxResults: EMBEDDED_COMMENTS, startAt: 0 };
        const h: Array<{ id: string; author: JiraFixturePerson | null; created: string; items: Array<{ field: string; fromString: string | null; toString: string | null }> }> = [
            { id: `${i}1`, author: people[i % people.length]!, created: iso(BASE, i + 24), items: [{ field: 'status', fromString: 'To Do', toString: status.name }] },
        ];
        if (i % 10 === 0) h.push({ id: `${i}2`, author: null, created: iso(BASE, i + 26), items: [{ field: 'priority', fromString: 'Medium', toString: 'High' }] });
        histories.set(id, h);
        issues.push({ id, key: keyOf(i), fields });
    }
    return {
        site: 'alpine-test.atlassian.net',
        cloudId: '9e1c1f6a-6ab1-4ce5-9b8c-6a4d2b3c1d00',
        email: 'importer@example.test',
        token: 'ATATT3xFfGF0-fixture-token-1234', // pragma: allowlist secret
        project: { id: '10000', key: 'ALP', name: 'Alpine' },
        otherProject: { id: '10001', key: 'OTH', name: 'Other' },
        issueTypes,
        priorities: ['Highest', 'High', 'Medium', 'Low', 'Lowest'].map((name, k) => ({ id: String(k + 1), name })),
        linkTypes: [
            { id: LINK.blocks, name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
            { id: LINK.cloners, name: 'Cloners', inward: 'is cloned by', outward: 'clones' },
            { id: LINK.duplicate, name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' },
            { id: LINK.relates, name: 'Relates', inward: 'relates to', outward: 'relates to' },
        ],
        fields: [
            { id: 'summary', name: 'Summary', custom: false, schema: { type: 'string' } },
            { id: FIELD.sprint, name: 'Sprint', custom: true, schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint', type: 'array' } },
            { id: FIELD.storyPoints, name: 'Story point estimate', custom: true, schema: { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:jsw-story-points', type: 'number' } },
            { id: FIELD.startDate, name: 'Start date', custom: true, schema: { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:datepicker', type: 'date' } },
            { id: LEFT_FIELD.severity, name: 'Severity', custom: true, schema: { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select', type: 'option' } },
            { id: LEFT_FIELD.customer, name: 'Customer', custom: true, schema: { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield', type: 'string' } },
            { id: LEFT_FIELD.rank, name: 'Rank', custom: true, schema: { custom: 'com.pyxis.greenhopper.jira:gh-lexo-rank', type: 'any' } },
        ],
        versions,
        people,
        issues,
        comments,
        histories,
        files,
    };
}
