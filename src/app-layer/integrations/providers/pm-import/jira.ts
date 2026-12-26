/**
 * The Jira Cloud reader of the PM module's imports (Islestone module A39c;
 * Islestone's `providers/import/jira.ts`, sub-phase 5.5b, same licensor; its owner
 * decisions 719, 720 and 723). Hand-written calls of Jira's REST API version 3, no
 * SDK, every one through `provider-http.ts`, every answer read with this file's
 * own Zod schemas of the fields it uses; an answer that does not parse is
 * `JiraUnreadableError`, never a crash of the job.
 *
 * A site is reached at its own host (a classic API token) or, when the site
 * refuses the token, through Atlassian's gateway under its cloud id (a scoped
 * token). The route that answered is kept with the site, so later reads go
 * straight to it.
 *
 * Endpoints and shapes were read from Atlassian's documentation and SDK by
 * Islestone, never against a real site; they are to be checked against one before
 * an operator opens Jira imports. Server-only.
 */
import { z } from 'zod';

import { IntegrationAuthError } from '@/app-layer/integrations/http-resilience';

import { ATLASSIAN_API_ORIGIN, downloadFromSource, importRequest, ImportScopeTooLargeError, ImportUnreadableError } from './provider-http';
import type { JiraCatalogue, JiraCatalogueStatus, JiraLeftField, JiraStatusCategory } from '@/lib/pm/import/jira-mapping';

/** The answer was not the shape this module reads. */
export class JiraUnreadableError extends ImportUnreadableError {
    constructor(what: string) {
        super('Jira', what);
        this.name = 'JiraUnreadableError';
    }
}

/** A catalogue read past its bound: refused with the count, never cut. */
export class JiraScopeTooLargeError extends ImportScopeTooLargeError {
    constructor(what: string, count: number) {
        super('Jira project', what, count);
        this.name = 'JiraScopeTooLargeError';
    }
}

export interface JiraCredential {
    email: string;
    token: string;
}

/** How to reach a connected site. */
export interface JiraConnection {
    site: string;
    cloudId: string;
    route: 'site' | 'gateway';
    credential: JiraCredential;
}

/** Bounds of the catalogue's reads (read one past, refused above). */
export const JIRA_LIMITS = {
    projects: 500,
    statuses: 500,
    types: 200,
    priorities: 100,
    linkTypes: 100,
    fields: 5_000,
    /** Custom fields the search is asked for beside its own; a site with more has the rest left uncounted, and says so. */
    customFields: 1_000,
    versions: 1_000,
    searchPage: 100,
    commentsPerIssue: 1_000,
    changesPerIssue: 2_000,
    changelogBatch: 100,
} as const;

function authHeader(c: JiraCredential): string {
    return `Basic ${Buffer.from(`${c.email}:${c.token}`, 'utf8').toString('base64')}`;
}

export function jiraBase(conn: Pick<JiraConnection, 'site' | 'cloudId' | 'route'>): string {
    return conn.route === 'gateway' ? `${ATLASSIAN_API_ORIGIN}/ex/jira/${conn.cloudId}` : `https://${conn.site}`;
}

function parse<T>(schema: z.ZodType<T>, json: unknown, what: string): T {
    const r = schema.safeParse(json);
    if (!r.success) throw new JiraUnreadableError(what);
    return r.data;
}

async function get<T>(conn: JiraConnection, path: string, schema: z.ZodType<T>, what: string): Promise<T> {
    const res = await importRequest(`${jiraBase(conn)}${path}`, { method: 'GET', headers: { Authorization: authHeader(conn.credential) } });
    return parse(schema, res.json, what);
}

async function post<T>(conn: JiraConnection, path: string, body: unknown, schema: z.ZodType<T>, what: string): Promise<T> {
    const res = await importRequest(`${jiraBase(conn)}${path}`, {
        method: 'POST',
        headers: { Authorization: authHeader(conn.credential), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return parse(schema, res.json, what);
}

const str = z.string().max(100_000);
const shortStr = z.string().max(1_000);
const idStr = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);

// ─── Connecting ────────────────────────────────────────────────────────────

const TenantInfoSchema = z.object({ cloudId: z.string().regex(/^[0-9a-f-]{8,64}$/i) });
const MyselfSchema = z.object({ accountId: idStr, displayName: shortStr.optional() });

export interface JiraConnectResult {
    cloudId: string;
    route: 'site' | 'gateway';
    accountId: string;
}

/**
 * Check a site and a token: the site's cloud id (no
 * credential sent), then `myself` on the site, then, when the site refuses
 * the token, on the gateway (a scoped token). A refusal on both throws the
 * site's `IntegrationAuthError`.
 */
export async function connectJira(site: string, credential: JiraCredential): Promise<JiraConnectResult> {
    const info = parse(TenantInfoSchema, (await importRequest(`https://${site}/_edge/tenant_info`, { method: 'GET' })).json, 'tenant_info');
    const cloudId = info.cloudId.toLowerCase();
    const base = { site, cloudId, credential };
    try {
        const me = await get({ ...base, route: 'site' }, '/rest/api/3/myself', MyselfSchema, 'myself');
        return { cloudId, route: 'site', accountId: me.accountId };
    } catch (err) {
        if (!(err instanceof IntegrationAuthError)) throw err;
        try {
            const me = await get({ ...base, route: 'gateway' }, '/rest/api/3/myself', MyselfSchema, 'myself');
            return { cloudId, route: 'gateway', accountId: me.accountId };
        } catch {
            throw err;
        }
    }
}

// ─── The catalogue ─────────────────────────────────────────────────────────

const ProjectSchema = z.object({ id: idStr, key: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/), name: shortStr });
const ProjectPageSchema = z.object({ values: z.array(ProjectSchema).max(100), isLast: z.boolean().optional(), total: z.number().int().optional() });

/** The site's projects the account can browse, at most 500 (read one past). */
export async function listJiraProjects(conn: JiraConnection): Promise<Array<{ id: string; key: string; name: string }>> {
    const out: Array<{ id: string; key: string; name: string }> = [];
    for (let startAt = 0; ; startAt += 50) {
        // guardrail-allow: n+1 — a bounded walk of the site's project pages, 50 a page, at most 11 pages.
        const page = await get(conn, `/rest/api/3/project/search?startAt=${startAt}&maxResults=50&orderBy=key`, ProjectPageSchema, 'project/search');
        out.push(...page.values);
        if (out.length > JIRA_LIMITS.projects) throw new JiraScopeTooLargeError('projects', page.total ?? out.length);
        if (page.isLast !== false || page.values.length === 0) break;
    }
    return out;
}

const StatusCategorySchema = z.object({ key: z.string().max(64) });
const ProjectStatusesSchema = z
    .array(
        z.object({
            id: idStr,
            name: shortStr,
            subtask: z.boolean().optional(),
            statuses: z.array(z.object({ id: idStr, name: shortStr, statusCategory: StatusCategorySchema.optional() })).max(1_000),
        }),
    )
    .max(1_000);
const PrioritiesSchema = z.array(z.object({ id: idStr, name: shortStr })).max(1_000);
const LinkTypesSchema = z.object({ issueLinkTypes: z.array(z.object({ id: idStr, name: shortStr, inward: shortStr, outward: shortStr })).max(1_000) });
const FieldsSchema = z
    .array(z.object({ id: idStr, name: shortStr, custom: z.boolean().optional(), schema: z.object({ custom: z.string().max(300).optional(), type: z.string().max(100).optional() }).optional() }))
    .max(20_000);
const VersionsSchema = z.array(z.object({ id: idStr, name: shortStr, releaseDate: z.string().max(40).optional(), archived: z.boolean().optional() })).max(20_000);

function category(key: string | undefined): JiraStatusCategory {
    return key === 'new' || key === 'indeterminate' || key === 'done' ? key : 'undefined';
}

function bounded<T>(rows: T[], max: number, what: string): T[] {
    if (rows.length > max) throw new JiraScopeTooLargeError(what, rows.length);
    return rows;
}

/** The fields the plan reads, by the custom types Jira Cloud gives them, else by name. */
function readFieldIds(fields: z.infer<typeof FieldsSchema>): JiraCatalogue['fields'] {
    const byType = (t: string) => fields.find((f) => f.schema?.custom === t)?.id ?? null;
    const byName = (...names: string[]) => fields.find((f) => names.includes(f.name.trim().toLowerCase()))?.id ?? null;
    return {
        sprint: byType('com.pyxis.greenhopper.jira:gh-sprint') ?? byName('sprint'),
        storyPoints: byType('com.atlassian.jira.plugin.system.customfieldtypes:jsw-story-points') ?? byName('story points', 'story point estimate'),
        startDate: byName('start date'),
    };
}

/** Jira's own bookkeeping, held in custom fields nobody fills in: the backlog's rank, the epic's link and colours, the development panel. */
const JIRA_OWN_FIELD = /:(?:gh-(?:lexo-rank|global-rank|epic-(?:link|label|color|status))|devsummarycf|jsw-issue-color)$/;

/** The custom fields a person fills in that the plan does not read (f4). */
function leftFields(fields: z.infer<typeof FieldsSchema>, read: JiraCatalogue['fields']): JiraLeftField[] {
    const taken = new Set(Object.values(read));
    return fields.filter((f) => f.custom === true && !taken.has(f.id) && !JIRA_OWN_FIELD.test(f.schema?.custom ?? '')).map((f) => ({ id: f.id, name: f.name }));
}

/** The catalogue of one project, every list bounded, with the custom fields an import leaves. */
export async function readJiraCatalogue(conn: JiraConnection, projectKey: string): Promise<JiraCatalogue & { customFields: JiraLeftField[] }> {
    const key = encodeURIComponent(projectKey);
    const [project, types, priorities, links, fields, versions] = await Promise.all([
        get(conn, `/rest/api/3/project/${key}`, ProjectSchema, 'project'),
        get(conn, `/rest/api/3/project/${key}/statuses`, ProjectStatusesSchema, 'project/statuses'),
        get(conn, '/rest/api/3/priority', PrioritiesSchema, 'priority'),
        get(conn, '/rest/api/3/issueLinkType', LinkTypesSchema, 'issueLinkType'),
        get(conn, '/rest/api/3/field', FieldsSchema, 'field'),
        get(conn, `/rest/api/3/project/${key}/versions`, VersionsSchema, 'project/versions'),
    ]);
    const statuses = new Map<string, JiraCatalogueStatus>();
    for (const t of types) for (const s of t.statuses) if (!statuses.has(s.id)) statuses.set(s.id, { id: s.id, name: s.name, category: category(s.statusCategory?.key) });
    bounded(fields, JIRA_LIMITS.fields, 'fields');
    const read = readFieldIds(fields);
    return {
        project: { id: project.id, key: project.key, name: project.name },
        statuses: bounded([...statuses.values()], JIRA_LIMITS.statuses, 'statuses'),
        types: bounded(types.map((t) => ({ id: t.id, name: t.name, subtask: t.subtask === true })), JIRA_LIMITS.types, 'issue types'),
        priorities: bounded(priorities.map((p) => p.name), JIRA_LIMITS.priorities, 'priorities'),
        linkTypes: bounded(links.issueLinkTypes, JIRA_LIMITS.linkTypes, 'link types'),
        versions: bounded(
            versions.filter((v) => v.archived !== true).map((v) => ({ id: v.id, name: v.name, releaseDate: /^\d{4}-\d{2}-\d{2}$/.test(v.releaseDate ?? '') ? v.releaseDate! : null })),
            JIRA_LIMITS.versions,
            'versions',
        ),
        fields: read,
        customFields: leftFields(fields, read),
    };
}

// ─── Search, comments, changelogs ──────────────────────────────────────────

const UserSchema = z
    .object({ accountId: idStr.optional(), displayName: shortStr.optional(), emailAddress: z.string().max(320).optional(), accountType: z.string().max(64).optional() })
    .nullable()
    .optional();
const AdfSchema = z.unknown();
const CommentSchema = z.object({ id: idStr, author: UserSchema, body: AdfSchema.optional(), created: z.string().max(40).optional() });
const SprintSchema = z.object({ id: z.union([z.number(), z.string().max(64)]), name: shortStr.optional(), state: z.string().max(64).optional(), startDate: z.string().max(40).optional(), endDate: z.string().max(40).optional() });

const IssueFieldsSchema = z
    .object({
        summary: str.nullable().optional(),
        description: AdfSchema.optional(),
        issuetype: z.object({ id: idStr, name: shortStr.optional(), subtask: z.boolean().optional() }).nullable().optional(),
        status: z.object({ id: idStr, name: shortStr.optional(), statusCategory: StatusCategorySchema.optional() }).nullable().optional(),
        priority: z.object({ name: shortStr }).nullable().optional(),
        assignee: UserSchema,
        reporter: UserSchema,
        labels: z.array(shortStr).max(1_000).nullable().optional(),
        components: z.array(z.object({ id: idStr.optional(), name: shortStr })).max(1_000).nullable().optional(),
        fixVersions: z.array(z.object({ id: idStr, name: shortStr, releaseDate: z.string().max(40).optional() })).max(1_000).nullable().optional(),
        parent: z.object({ id: idStr, key: shortStr.optional() }).nullable().optional(),
        duedate: z.string().max(40).nullable().optional(),
        created: z.string().max(40).nullable().optional(),
        resolutiondate: z.string().max(40).nullable().optional(),
        statuscategorychangedate: z.string().max(40).nullable().optional(),
        timeoriginalestimate: z.number().nullable().optional(),
        comment: z.object({ comments: z.array(CommentSchema).max(10_000), total: z.number().int().optional() }).nullable().optional(),
        issuelinks: z
            .array(
                z.object({
                    id: idStr,
                    type: z.object({ id: idStr }),
                    inwardIssue: z.object({ id: idStr, key: shortStr.optional() }).optional(),
                    outwardIssue: z.object({ id: idStr, key: shortStr.optional() }).optional(),
                }),
            )
            .max(10_000)
            .nullable()
            .optional(),
        attachment: z
            .array(z.object({ id: idStr, filename: z.string().max(1_000), size: z.number().int().nonnegative(), mimeType: z.string().max(255).optional(), created: z.string().max(40).optional() }))
            .max(10_000)
            .nullable()
            .optional(),
        worklog: z.object({ total: z.number().int().optional() }).nullable().optional(),
        votes: z.object({ votes: z.number().int().optional() }).nullable().optional(),
        // Counted and left (f4): whatever shape they have, only whether they hold something is asked.
        watches: z.object({ watchCount: z.number().int().optional().catch(undefined) }).nullable().optional().catch(undefined),
        versions: z.unknown(),
        environment: z.unknown(),
    })
    .catchall(z.unknown());

const IssueSchema = z.object({ id: idStr, key: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}-[1-9]\d{0,8}$/), fields: IssueFieldsSchema });
export type JiraIssue = z.infer<typeof IssueSchema>;
const SearchSchema = z.object({ issues: z.array(IssueSchema).max(5_000), nextPageToken: z.string().max(10_000).nullable().optional() });

/** The fields an import asks for (the catalogue's field ids added). */
export function jiraSearchFields(fields: JiraCatalogue['fields']): string[] {
    const base = [
        'summary', 'description', 'issuetype', 'status', 'priority', 'assignee', 'reporter', 'labels', 'components', 'fixVersions', 'parent', 'duedate',
        'created', 'resolutiondate', 'statuscategorychangedate', 'timeoriginalestimate', 'comment', 'issuelinks', 'attachment', 'worklog', 'votes',
        'watches', 'versions', 'environment',
    ];
    return [...base, ...[fields.storyPoints, fields.sprint, fields.startDate].filter((f): f is string => f !== null)];
}

/** Whether a field holds something: Jira answers null, an empty text or an empty list for one nobody filled in. */
export const holdsValue = (value: unknown): boolean => !(value === undefined || value === null || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0));

/**
 * One page of `/rest/api/3/search/jql` (the old `/search` is gone): at most 100
 * issues. Asked with a POST: a site's custom fields are named one by one, and an
 * address holds only so many.
 */
export async function searchJiraIssues(conn: JiraConnection, jql: string, fields: readonly string[], nextPageToken: string | null): Promise<{ issues: JiraIssue[]; nextPageToken: string | null }> {
    const page = await post(conn, '/rest/api/3/search/jql', { jql, maxResults: JIRA_LIMITS.searchPage, fields, ...(nextPageToken ? { nextPageToken } : {}) }, SearchSchema, 'search/jql');
    return { issues: page.issues, nextPageToken: page.nextPageToken ?? null };
}

export function readSprints(raw: unknown): Array<z.infer<typeof SprintSchema>> {
    const r = z.array(SprintSchema).max(1_000).safeParse(raw);
    return r.success ? r.data : [];
}

const CommentPageSchema = z.object({ comments: z.array(CommentSchema).max(5_000), total: z.number().int(), startAt: z.number().int().optional() });
export type JiraComment = z.infer<typeof CommentSchema>;

/** Every comment of an issue, oldest first, at most `JIRA_LIMITS.commentsPerIssue` (the rest counted). */
export async function readAllJiraComments(conn: JiraConnection, issueId: string): Promise<{ comments: JiraComment[]; total: number }> {
    const out: JiraComment[] = [];
    let total = 0;
    for (let startAt = 0; out.length < JIRA_LIMITS.commentsPerIssue; ) {
        // guardrail-allow: n+1 — one issue's comment pages, 100 a page, at most ten pages.
        const page = await get(conn, `/rest/api/3/issue/${encodeURIComponent(issueId)}/comment?startAt=${startAt}&maxResults=100&orderBy=created`, CommentPageSchema, 'issue/comment');
        total = page.total;
        out.push(...page.comments);
        startAt += page.comments.length;
        if (page.comments.length === 0 || startAt >= page.total) break;
    }
    return { comments: out.slice(0, JIRA_LIMITS.commentsPerIssue), total };
}

/**
 * A changelog item. Jira names the new value `toString`, which every object
 * inherits: only the answer's own fields are read, so an item without one is
 * a change to nothing, not an answer that cannot be read.
 */
const ChangeItemSchema = z.preprocess(
    (raw) => {
        if (typeof raw !== 'object' || raw === null) return raw;
        const own = new Map<string, unknown>(Object.entries(raw));
        return { field: own.get('field'), from: own.get('fromString'), to: own.get('toString') };
    },
    z.object({ field: shortStr, from: z.string().max(10_000).nullable().optional(), to: z.string().max(10_000).nullable().optional() }),
);
const HistorySchema = z.object({ id: idStr, author: UserSchema, created: z.string().max(40), items: z.array(ChangeItemSchema).max(1_000) });
const BulkChangelogSchema = z.object({
    issueChangeLogs: z.array(z.object({ issueId: idStr, changeHistories: z.array(HistorySchema).max(10_000) })).max(1_000),
    nextPageToken: z.string().max(10_000).nullable().optional(),
});
export type JiraHistory = z.infer<typeof HistorySchema>;

/**
 * The changelogs of up to 100 issues, every page (`POST changelog/bulkfetch`:
 * at most 1,000 issues a request, oldest first), each issue's cut at
 * `JIRA_LIMITS.changesPerIssue` histories.
 */
export async function readJiraChangelogs(conn: JiraConnection, issueIds: readonly string[]): Promise<Map<string, JiraHistory[]>> {
    const out = new Map<string, JiraHistory[]>();
    if (issueIds.length === 0) return out;
    let token: string | null = null;
    for (let guard = 0; guard < 1_000; guard++) {
        // guardrail-allow: n+1 — the bulk changelog's pages for one page of issues.
        const page: z.infer<typeof BulkChangelogSchema> = await post(conn, '/rest/api/3/changelog/bulkfetch', { issueIdsOrKeys: issueIds, maxResults: 1_000, ...(token ? { nextPageToken: token } : {}) }, BulkChangelogSchema, 'changelog/bulkfetch');
        for (const log of page.issueChangeLogs) {
            const list = out.get(log.issueId) ?? [];
            for (const h of log.changeHistories) if (list.length < JIRA_LIMITS.changesPerIssue) list.push(h);
            out.set(log.issueId, list);
        }
        token = page.nextPageToken ?? null;
        if (!token) break;
    }
    return out;
}

/** An attachment's bytes into `target` (the content route, then one hop to Atlassian's media origin). */
export async function downloadJiraAttachment(conn: JiraConnection, attachmentId: string, target: string, maxBytes: bigint): Promise<bigint> {
    return downloadFromSource(`${jiraBase(conn)}/rest/api/3/attachment/content/${encodeURIComponent(attachmentId)}`, { Authorization: authHeader(conn.credential) }, target, maxBytes);
}
