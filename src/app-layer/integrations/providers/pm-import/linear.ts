/**
 * The Linear reader of the PM module's imports (Islestone module A40a; Islestone's
 * sub-phase 5.5c as its owner decisions 719, 721, 723 and 727 describe it, never
 * built there). GraphQL queries written by hand, no SDK, every one sent through
 * `provider-http.ts` to one address, every answer read with this file's own Zod
 * schemas of the fields it uses.
 *
 * Read from Linear's own pages and its published schema on 2026-12-22, never
 * against a real workspace (linear.app/developers: `graphql`, `pagination`,
 * `rate-limiting`, `file-storage-authentication`):
 *
 *   - A personal API key is sent as the `Authorization` header by itself.
 *   - GraphQL may answer part of a query with an `errors` list and HTTP 200. An
 *     import never keeps a part: any error stops the read. `RATELIMITED` is a
 *     wait, a refused key the refused credential.
 *   - A page is at most 250 records, and one query at most 10,000 points of
 *     complexity (an object 1, a property 0.1, a connection's children times its
 *     page), 3,000,000 an hour with 2,500 requests. The issues' query stays under
 *     the first with 20 issues and 10 of each thing they hold
 *     (`tests/unit/pm/import-linear-reader.test.ts` counts it); an issue with more
 *     is read on by itself.
 *   - Archived records are read when a query says so; the trash is among them,
 *     marked.
 *
 * Server-only.
 */
import { z } from 'zod';

import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import type { LinearCatalogue } from '@/lib/pm/import/linear-mapping';

import { downloadFromSource, fileSizeAtSource, importRequest, ImportScopeTooLargeError, ImportSourceHttpError, ImportUnreadableError, LINEAR_API_URL, LINEAR_FILES_ORIGIN, type ImportResponse } from './provider-http';

/** The answer was not the shape this module reads, or Linear said it could not answer whole. */
export class LinearUnreadableError extends ImportUnreadableError {
    constructor(what: string) {
        super('Linear', what);
        this.name = 'LinearUnreadableError';
    }
}

/** How to reach a connected workspace: the key alone, which names its workspace. */
export interface LinearConnection {
    apiKey: string;
}

/** Bounds of the reads. */
export const LINEAR_LIMITS = {
    teams: 500,
    statuses: 250,
    initiatives: 1_000,
    issuePage: 20,
    /** Of each thing an issue holds: what its page carries, then what a page of its own does. */
    partPage: 10,
    partRest: 50,
    labelsPerIssue: 200,
    commentsPerIssue: 1_000,
    changesPerIssue: 2_000,
    relationsPerIssue: 1_000,
} as const;

// ─── Asking ────────────────────────────────────────────────────────────────

const ErrorsSchema = z.array(z.object({ extensions: z.object({ code: z.string().max(200).optional() }).optional() })).max(1_000);
const EnvelopeSchema = z.object({ data: z.unknown().optional(), errors: ErrorsSchema.nullable().optional() });

/** GraphQL's errors as the import's own: never their message, which may quote the query. */
function refusalOf(res: ImportResponse, codes: readonly string[], what: string): Error {
    const { origin } = new URL(LINEAR_API_URL);
    if (codes.includes('RATELIMITED')) return new IntegrationRateLimitedError(origin, res.retryAfterMs, res.status);
    if (codes.includes('AUTHENTICATION_ERROR')) return new IntegrationAuthError(res.status, origin);
    return res.status >= 400 ? new ImportSourceHttpError(res.status) : new LinearUnreadableError(what);
}

async function ask<T>(conn: LinearConnection, query: string, variables: Record<string, unknown>, schema: z.ZodType<T>, what: string): Promise<T> {
    const res = await importRequest(LINEAR_API_URL, {
        method: 'POST',
        headers: { Authorization: conn.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables }),
    });
    const envelope = EnvelopeSchema.safeParse(res.json);
    const errors = envelope.success ? (envelope.data.errors ?? []) : [];
    if (!envelope.success || errors.length > 0 || res.status >= 400) throw refusalOf(res, errors.map((e) => e.extensions?.code?.toUpperCase() ?? ''), what);
    const parsed = schema.safeParse(envelope.data.data);
    if (!parsed.success) throw new LinearUnreadableError(what);
    return parsed.data;
}

const idStr = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const shortStr = z.string().max(1_000);
const instant = z.string().max(40);
const PageInfoSchema = z.object({ hasNextPage: z.boolean(), endCursor: z.string().max(1_000).nullable().optional() });
const pageOf = <T extends z.ZodType>(node: T) => z.object({ nodes: z.array(node).max(250), pageInfo: PageInfoSchema });
/** The next page's cursor, or null at the end. */
const nextOf = (info: z.infer<typeof PageInfoSchema>): string | null => (info.hasNextPage ? (info.endCursor ?? null) : null);
const PAGE_INFO = 'pageInfo { hasNextPage endCursor }';

// ─── Connecting and the catalogue ──────────────────────────────────────────

const WorkspaceSchema = z.object({ organization: z.object({ id: idStr, name: shortStr, urlKey: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/) }) });

/** Check a key: the workspace it opens. */
export async function connectLinear(conn: LinearConnection): Promise<{ id: string; name: string; urlKey: string }> {
    return (await ask(conn, 'query Workspace { organization { id name urlKey } }', {}, WorkspaceSchema, 'organization')).organization;
}

const TeamSchema = z.object({ id: idStr, key: z.string().regex(/^[A-Z0-9][A-Z0-9_]{0,63}$/), name: shortStr });
const TeamsSchema = z.object({ teams: pageOf(TeamSchema) });

/** The workspace's teams the key can read, at most 500 (read one past). */
export async function listLinearTeams(conn: LinearConnection): Promise<Array<{ id: string; key: string; name: string }>> {
    const out: Array<{ id: string; key: string; name: string }> = [];
    let after: string | null = null;
    do {
        // guardrail-allow: n+1 — a bounded walk of the workspace's teams, 100 a page.
        const { teams }: z.infer<typeof TeamsSchema> = await ask(conn, `query Teams($after: String) { teams(first: 100, after: $after) { nodes { id key name } ${PAGE_INFO} } }`, { after }, TeamsSchema, 'teams');
        out.push(...teams.nodes);
        if (out.length > LINEAR_LIMITS.teams) throw new ImportScopeTooLargeError('Linear workspace', 'teams', out.length);
        after = nextOf(teams.pageInfo);
    } while (after);
    return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}

const StateSchema = z.object({ id: idStr, name: shortStr, type: z.string().max(64), position: z.number() });
const TeamStatesSchema = z.object({ teams: z.object({ nodes: z.array(TeamSchema.extend({ timezone: z.string().max(100), states: pageOf(StateSchema) })).max(1) }) });
const InitiativesSchema = z.object({ initiatives: pageOf(z.object({ id: idStr })) });

/** How many initiatives the workspace has, or null when the key may not read them: they are only counted. */
async function countInitiatives(conn: LinearConnection): Promise<number | null> {
    let count = 0;
    let after: string | null = null;
    try {
        do {
            // guardrail-allow: n+1 — a bounded count, 250 a page, at most four pages.
            const { initiatives }: z.infer<typeof InitiativesSchema> = await ask(conn, `query Initiatives($after: String) { initiatives(first: 250, after: $after) { nodes { id } ${PAGE_INFO} } }`, { after }, InitiativesSchema, 'initiatives');
            count += initiatives.nodes.length;
            after = nextOf(initiatives.pageInfo);
        } while (after && count < LINEAR_LIMITS.initiatives);
    } catch (err) {
        if (err instanceof LinearUnreadableError || err instanceof ImportSourceHttpError) return null;
        throw err;
    }
    return count;
}

/** The catalogue of one team: its states, archived ones too, since an old issue may be in one. */
export async function readLinearCatalogue(conn: LinearConnection, teamId: string): Promise<LinearCatalogue> {
    const query = `query Team($id: ID!) { teams(filter: { id: { eq: $id } }, first: 1) { nodes { id key name timezone states(first: 250, includeArchived: true) { nodes { id name type position } ${PAGE_INFO} } } } }`;
    const team = (await ask(conn, query, { id: teamId }, TeamStatesSchema, 'team')).teams.nodes[0];
    if (!team) throw new ImportSourceHttpError(404);
    if (team.states.pageInfo.hasNextPage) throw new ImportScopeTooLargeError('Linear team', 'statuses', LINEAR_LIMITS.statuses + 1);
    return {
        team: { id: team.id, key: team.key, name: team.name },
        statuses: [...team.states.nodes].sort((a, b) => a.position - b.position).map(({ id, name, type }) => ({ id, name, type })),
        timeZone: team.timezone,
        initiatives: await countInitiatives(conn),
    };
}

// ─── The issues ────────────────────────────────────────────────────────────

const UserSchema = z.object({ id: idStr, name: shortStr, email: z.string().max(320), app: z.boolean() }).nullable().optional();
const NamedSchema = z.object({ name: shortStr }).nullable().optional();
const BotSchema = z.object({ name: shortStr.nullable().optional() }).nullable().optional();
const LinkEndSchema = z.object({ id: idStr, identifier: shortStr });
const CommentSchema = z.object({ id: idStr, body: z.string().max(1_000_000), quotedText: z.string().max(1_000_000).nullable().optional(), createdAt: instant, user: UserSchema, externalUser: NamedSchema, botActor: BotSchema });
const LabelSchema = z.object({ id: idStr, name: shortStr, parent: NamedSchema });
const RelationSchema = z.object({ id: idStr, type: z.string().max(64), relatedIssue: LinkEndSchema });
const InverseRelationSchema = z.object({ id: idStr, type: z.string().max(64), issue: LinkEndSchema });
const CycleNameSchema = z.object({ number: z.number(), name: shortStr.nullable().optional() }).nullable().optional();
const KeySchema = z.object({ identifier: shortStr }).nullable().optional();
const maybe = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const HistorySchema = z.object({
    id: idStr,
    createdAt: instant,
    actor: UserSchema,
    botActor: BotSchema,
    fromTitle: maybe(z.string().max(100_000)),
    toTitle: maybe(z.string().max(100_000)),
    fromPriority: maybe(z.number()),
    toPriority: maybe(z.number()),
    fromEstimate: maybe(z.number()),
    toEstimate: maybe(z.number()),
    fromDueDate: maybe(instant),
    toDueDate: maybe(instant),
    updatedDescription: maybe(z.boolean()),
    archived: maybe(z.boolean()),
    fromState: NamedSchema,
    toState: NamedSchema,
    fromAssignee: NamedSchema,
    toAssignee: NamedSchema,
    fromCycle: CycleNameSchema,
    toCycle: CycleNameSchema,
    fromProject: NamedSchema,
    toProject: NamedSchema,
    fromProjectMilestone: NamedSchema,
    toProjectMilestone: NamedSchema,
    fromParent: KeySchema,
    toParent: KeySchema,
    fromTeam: NamedSchema,
    toTeam: NamedSchema,
    addedLabels: maybe(z.array(z.object({ name: shortStr })).max(1_000)),
    removedLabels: maybe(z.array(z.object({ name: shortStr })).max(1_000)),
});

const PERSON = 'id name email app';
const FROM_TO = (name: string, fields: string) => `from${name} { ${fields} } to${name} { ${fields} }`;

/** The lists an issue holds: what each record is read with, its shape, and how many are kept (the rest of `comments` and `attachments` counted). */
const PARTS = {
    labels: { fields: 'id name parent { name }', node: LabelSchema, keep: LINEAR_LIMITS.labelsPerIssue },
    comments: { fields: `id body quotedText createdAt user { ${PERSON} } externalUser { name } botActor { name }`, node: CommentSchema, keep: LINEAR_LIMITS.commentsPerIssue },
    relations: { fields: 'id type relatedIssue { id identifier }', node: RelationSchema, keep: LINEAR_LIMITS.relationsPerIssue },
    inverseRelations: { fields: 'id type issue { id identifier }', node: InverseRelationSchema, keep: LINEAR_LIMITS.relationsPerIssue },
    attachments: { fields: 'id', node: z.object({ id: idStr }), keep: 0 },
    history: {
        fields: [
            `id createdAt actor { ${PERSON} } botActor { name } fromTitle toTitle fromPriority toPriority fromEstimate toEstimate fromDueDate toDueDate updatedDescription archived`,
            FROM_TO('State', 'name'),
            FROM_TO('Assignee', 'name'),
            FROM_TO('Cycle', 'number name'),
            FROM_TO('Project', 'name'),
            FROM_TO('ProjectMilestone', 'name'),
            FROM_TO('Parent', 'identifier'),
            FROM_TO('Team', 'name'),
            'addedLabels { name } removedLabels { name }',
        ].join(' '),
        node: HistorySchema,
        keep: LINEAR_LIMITS.changesPerIssue,
    },
} as const;
type Part = keyof typeof PARTS;
type NodeOf<P extends Part> = z.infer<(typeof PARTS)[P]['node']>;
const PART_NAMES = Object.keys(PARTS) as Part[];

const partText = (part: Part, page: number, after = '') => `${part}(first: ${page}${after}) { nodes { ${PARTS[part].fields} } ${PAGE_INFO} }`;

/** The issues' query, a page of a team's, newest first. */
export const LINEAR_ISSUES_QUERY = `query Issues($team: ID!, $after: String) {
  issues(filter: { team: { id: { eq: $team } } }, first: ${LINEAR_LIMITS.issuePage}, after: $after, includeArchived: true) {
    nodes {
      id identifier title description priority estimate dueDate createdAt startedAt completedAt canceledAt addedToTeamAt trashed previousIdentifiers
      state { id }
      assignee { ${PERSON} }
      parent { id }
      cycle { id number name startsAt endsAt }
      project { id name targetDate }
      projectMilestone { name }
      reactions { id }
      ${PART_NAMES.map((p) => partText(p, LINEAR_LIMITS.partPage)).join('\n      ')}
    }
    ${PAGE_INFO}
  }
}`;

/** The query of what is left of one of an issue's lists. */
export const linearPartQuery = (part: Part): string => `query Part($id: String!, $after: String) { issue(id: $id) { ${partText(part, LINEAR_LIMITS.partRest, ', after: $after')} } }`;

const IssueSchema = z.object({
    id: idStr,
    identifier: z.string().regex(/^[A-Z0-9][A-Z0-9_]{0,63}-[1-9]\d{0,8}$/),
    title: z.string().max(100_000),
    description: z.string().max(4_000_000).nullable().optional(),
    priority: z.number(),
    estimate: maybe(z.number()),
    dueDate: maybe(instant),
    createdAt: instant,
    startedAt: maybe(instant),
    completedAt: maybe(instant),
    canceledAt: maybe(instant),
    addedToTeamAt: maybe(instant),
    trashed: maybe(z.boolean()),
    previousIdentifiers: z.array(shortStr).max(1_000),
    state: z.object({ id: idStr }),
    assignee: UserSchema,
    parent: maybe(z.object({ id: idStr })),
    cycle: maybe(z.object({ id: idStr, number: z.number(), name: maybe(shortStr), startsAt: instant, endsAt: instant })),
    project: maybe(z.object({ id: idStr, name: shortStr, targetDate: maybe(instant) })),
    projectMilestone: NamedSchema,
    reactions: z.array(z.object({ id: idStr })).max(10_000),
    labels: pageOf(LabelSchema),
    comments: pageOf(CommentSchema),
    relations: pageOf(RelationSchema),
    inverseRelations: pageOf(InverseRelationSchema),
    attachments: pageOf(z.object({ id: idStr })),
    history: pageOf(HistorySchema),
});
type RawIssue = z.infer<typeof IssueSchema>;
const IssuesSchema = z.object({ issues: pageOf(IssueSchema) });

export type LinearUser = NonNullable<z.infer<typeof UserSchema>>;
export type LinearComment = NodeOf<'comments'>;
export type LinearHistory = NodeOf<'history'>;

/** One issue with everything it holds: the lists whole up to their bounds, and how many records are past them. */
export interface LinearIssue extends Omit<RawIssue, Part | 'trashed'> {
    labels: NodeOf<'labels'>[];
    comments: LinearComment[];
    relations: NodeOf<'relations'>[];
    inverseRelations: NodeOf<'inverseRelations'>[];
    history: LinearHistory[];
    commentsBeyond: number;
    /** Its links to pages elsewhere (a pull request, a conversation), which are counted. */
    links: number;
}

/** A list read to its end, or to its bound: what is kept, and how many a full read of a counted list passes over. */
async function wholePart<P extends Part>(conn: LinearConnection, issueId: string, part: P, first: { nodes: NodeOf<P>[]; pageInfo: z.infer<typeof PageInfoSchema> }): Promise<{ kept: NodeOf<P>[]; beyond: number }> {
    const { node, keep } = PARTS[part];
    const counted = part === 'comments' || part === 'attachments';
    const kept = first.nodes.slice(0, keep);
    let seen = first.nodes.length;
    let after = nextOf(first.pageInfo);
    const schema = z.object({ issue: z.object({ [part]: pageOf(node) }) });
    // A list that is only counted is read to its end; at most 1,000 pages of it.
    for (let page = 0; after && page < 1_000 && (counted || kept.length < keep); page++) {
        // guardrail-allow: n+1 — one issue's own list, only when its page did not carry it whole.
        const answer = await ask(conn, linearPartQuery(part), { id: issueId, after }, schema, `issue/${part}`);
        const more = answer.issue[part] as unknown as { nodes: NodeOf<P>[]; pageInfo: z.infer<typeof PageInfoSchema> };
        kept.push(...more.nodes.slice(0, Math.max(0, keep - kept.length)));
        seen += more.nodes.length;
        after = nextOf(more.pageInfo);
    }
    return { kept, beyond: seen - kept.length };
}

/** One page of a team's issues, archived ones among them; what is in the trash is only counted. */
export async function readLinearIssues(conn: LinearConnection, teamId: string, after: string | null): Promise<{ issues: LinearIssue[]; trashed: number; next: string | null }> {
    const { issues: page } = await ask(conn, LINEAR_ISSUES_QUERY, { team: teamId, after }, IssuesSchema, 'issues');
    const issues: LinearIssue[] = [];
    const live = page.nodes.filter((i) => i.trashed !== true);
    for (const raw of live) {
        const { labels, comments, relations, inverseRelations, attachments, history, ...issue } = raw;
        // guardrail-allow: n+1 — the lists of one issue at a time, each a request only when it is longer than its page.
        const read = {
            labels: await wholePart(conn, issue.id, 'labels', labels),
            comments: await wholePart(conn, issue.id, 'comments', comments),
            relations: await wholePart(conn, issue.id, 'relations', relations),
            inverseRelations: await wholePart(conn, issue.id, 'inverseRelations', inverseRelations),
            attachments: await wholePart(conn, issue.id, 'attachments', attachments),
            history: await wholePart(conn, issue.id, 'history', history),
        };
        issues.push({
            ...issue,
            labels: read.labels.kept,
            comments: read.comments.kept,
            relations: read.relations.kept,
            inverseRelations: read.inverseRelations.kept,
            history: read.history.kept,
            commentsBeyond: read.comments.beyond,
            links: read.attachments.beyond,
        });
    }
    return { issues, trashed: page.nodes.length - live.length, next: nextOf(page.pageInfo) };
}

// ─── Files ─────────────────────────────────────────────────────────────────

/** Whether an address is a file Linear keeps: only such a one is ever asked with the key. */
export const isLinearFile = (url: string): boolean => url.startsWith(`${LINEAR_FILES_ORIGIN}/`);

/** A file's size, or null when Linear does not give the file. */
export const linearFileSize = (conn: LinearConnection, url: string): Promise<number | null> => fileSizeAtSource(url, { Authorization: conn.apiKey });

/** A file's bytes into `target`. */
export const downloadLinearFile = (conn: LinearConnection, url: string, target: string, maxBytes: bigint): Promise<bigint> => downloadFromSource(url, { Authorization: conn.apiKey }, target, maxBytes);
