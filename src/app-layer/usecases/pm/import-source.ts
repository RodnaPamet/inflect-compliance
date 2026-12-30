/**
 * Connected sources, and making a Jira import from one (Islestone modules A39d
 * and A40a; Islestone's `usecases/import/import-source.ts`, sub-phase 5.5b, same
 * licensor; its owner decisions 720 to 723 and 726). What only Linear asks,
 * connecting a workspace and importing one of its teams, is
 * `import-linear-source.ts`'s.
 *
 *   - Connect: the act of one who administers the module, a person. The site's
 *     address is checked against `JIRA_SITE_PATTERN` before any request and the
 *     token with `myself` (on the site, else on Atlassian's gateway for a scoped
 *     token), then both are stored encrypted under the workspace's key
 *     (`ImportSource.credentialEncrypted`, the manifest). Connecting a site the
 *     workspace already holds replaces its token.
 *   - Remove: the credential destroyed at once; the row kept for the imports
 *     that name it. Nothing is revoked at the source: an API token is its
 *     person's to revoke there, and the page says so.
 *   - `removeUnusedImportSources`, nightly: a source unused for 30 days is
 *     removed once no import of it is checking, importing or undoing.
 *   - A Jira import is made from a source and one project of it (and a JQL
 *     filter), the project's catalogue read once, bounded, and stored encrypted
 *     in the import's scope.
 *
 * The credential reaches no log, audit entry or answer (the hint is its last
 * four characters), and neither does an address below the site's host.
 */
import type { ImportSourceKind } from '@prisma/client';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { connectJira, JIRA_LIMITS, listJiraProjects, readJiraCatalogue, type JiraConnection } from '@/app-layer/integrations/providers/pm-import/jira';
import { listLinearTeams, type LinearConnection } from '@/app-layer/integrations/providers/pm-import/linear';
import { ImportEgressRefusedError, ImportScopeTooLargeError, ImportSourceHttpError, ImportSourceUnreachableError, ImportUnreadableError } from '@/app-layer/integrations/providers/pm-import/provider-http';
import { assertCanImport } from '@/app-layer/policies/pm/import';
import { ImportSourceRepository, WorkImportRepository, type ImportSourceRow, type WorkImportRow } from '@/app-layer/repositories/pm/ImportRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import { lockActiveMaker } from '@/app-layer/usecases/active-maker';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { normaliseJiraSite } from '@/lib/pm/import/jira-site';
import type { ImportSourceDto, WorkImportDto } from '@/lib/pm/import/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { assertImportKindOpen, getWorkImport, parseIssueScope, parseTargetMapping, sourceProjectOf, type IssueScope } from './work-import';

/** A source unused this long is removed (decision 722). */
export const IMPORT_SOURCE_UNUSED_DAYS = 30;
/** A workspace's live sources, at most: Settings lists them all. */
const SOURCES_SHOWN = 50;

/** The stored credential, encrypted as one value. */
interface StoredJiraCredential {
    kind: 'jira';
    email: string;
    token: string;
    route: 'site' | 'gateway';
}

/** Linear's: the key alone, which names its workspace. */
export interface StoredLinearCredential {
    kind: 'linear';
    apiKey: string;
}

/** A tracker a workspace connects. */
type TrackerKind = Exclude<ImportSourceKind, 'CSV'>;

/** A source's failure as a code (never the source's body); null for any other error. */
export function sourceFailureCode(err: unknown): string | null {
    if (err instanceof IntegrationAuthError) return 'SOURCE_REFUSED';
    if (err instanceof IntegrationRateLimitedError) return 'SOURCE_RATE_LIMITED';
    if (err instanceof ImportEgressRefusedError) return 'SOURCE_EGRESS_REFUSED';
    if (err instanceof ImportSourceUnreachableError) return 'SOURCE_UNREACHABLE';
    if (err instanceof ImportSourceHttpError) return err.status >= 500 ? 'SOURCE_UNREACHABLE' : err.status === 404 ? 'SOURCE_NOT_FOUND' : 'SOURCE_UNREADABLE';
    if (err instanceof ImportUnreadableError) return 'SOURCE_UNREADABLE';
    if (err instanceof ImportScopeTooLargeError) return 'IMPORT_SCOPE_TOO_LARGE';
    return null;
}

/** A source's failure met while a person waits: a 400, or a 422 for a project too large, with its code. */
function jiraRefusal(err: unknown): unknown {
    const reason = sourceFailureCode(err);
    switch (reason) {
        case 'SOURCE_REFUSED':
            return badRequest('Jira refused the email and API token.', { reason });
        case 'SOURCE_RATE_LIMITED':
            return badRequest('Jira asked for a pause. Try again in a minute.', { reason });
        case 'SOURCE_EGRESS_REFUSED':
            return badRequest('That address is not a Jira Cloud site this product may reach.', { reason });
        case 'SOURCE_UNREACHABLE':
            return badRequest('Jira did not answer. Try again later.', { reason });
        case 'SOURCE_NOT_FOUND':
            return badRequest('Jira has no such project, or the account cannot see it.', { reason });
        case 'SOURCE_UNREADABLE':
            return badRequest('Jira answered in a form this product cannot read.', { reason });
        case 'IMPORT_SCOPE_TOO_LARGE': {
            const { what, count } = err as ImportScopeTooLargeError;
            return new AppError('The Jira project holds more than an import reads.', 'UNPROCESSABLE_ENTITY', 422, true, { reason, what, count });
        }
        default:
            return err;
    }
}

/** The same of Linear's. */
function linearRefusal(err: unknown): unknown {
    const reason = sourceFailureCode(err);
    switch (reason) {
        case 'SOURCE_REFUSED':
            return badRequest('Linear refused the API key.', { reason });
        case 'SOURCE_RATE_LIMITED':
            return badRequest('Linear asked for a pause. Try again in a few minutes.', { reason });
        case 'SOURCE_EGRESS_REFUSED':
            return badRequest('Linear answered from an address this product may not reach.', { reason });
        case 'SOURCE_UNREACHABLE':
            return badRequest('Linear did not answer. Try again later.', { reason });
        case 'SOURCE_NOT_FOUND':
            return badRequest('Linear has no such team, or the key cannot read it.', { reason });
        case 'SOURCE_UNREADABLE':
            return badRequest('Linear answered in a form this product cannot read.', { reason });
        case 'IMPORT_SCOPE_TOO_LARGE': {
            const { what, count } = err as ImportScopeTooLargeError;
            return new AppError('The Linear team holds more than an import reads.', 'UNPROCESSABLE_ENTITY', 422, true, { reason, what, count });
        }
        default:
            return err;
    }
}

const REFUSALS: Record<TrackerKind, (err: unknown) => unknown> = { JIRA: jiraRefusal, LINEAR: linearRefusal };

async function dtosOf(db: PrismaTx, ctx: RequestContext, rows: readonly ImportSourceRow[]): Promise<ImportSourceDto[]> {
    const people = await PmMemberRepository.partiesOf(db, ctx, [...new Set(rows.flatMap((r) => r.connectedByUserId ?? []))]);
    return rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        site: row.sourceHost,
        label: row.label,
        credentialHint: row.credentialHint,
        refused: row.refusedAt !== null,
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        connectedBy: row.connectedByUserId ? { id: row.connectedByUserId, name: people.get(row.connectedByUserId)?.name ?? null } : null,
    }));
}

async function auditSource(db: PrismaTx, ctx: RequestContext, action: 'IMPORT_SOURCE_CONNECTED' | 'IMPORT_SOURCE_REMOVED', row: Pick<ImportSourceRow, 'id' | 'kind' | 'sourceHost'>, operation: 'created' | 'updated' | 'deleted', details: string, metadata: Record<string, unknown>): Promise<void> {
    await logEvent(db, ctx, {
        action,
        entityType: 'ImportSource',
        entityId: row.id,
        details,
        detailsJson: { category: 'entity_lifecycle', entityName: 'ImportSource', operation },
        metadata: { sourceKind: row.kind, host: row.sourceHost, ...metadata },
    });
}

export async function listImportSources(ctx: RequestContext): Promise<ImportSourceDto[]> {
    await assertCanImport(ctx);
    return runInPmReadContext(ctx, async (db) => dtosOf(db, ctx, await ImportSourceRepository.listLive(db, ctx, SOURCES_SHOWN)));
}

/**
 * Connect a Jira Cloud site (decision 720). The site and the token are checked
 * before anything is stored; a site already connected takes the new token.
 */
export async function connectJiraSource(ctx: RequestContext, input: { site: string; email: string; token: string; label?: string | null }): Promise<ImportSourceDto> {
    await assertCanImport(ctx);
    assertImportKindOpen('JIRA');
    const site = normaliseJiraSite(input.site);
    if (!site) throw badRequest('Give the site as <name>.atlassian.net.', { reason: 'SITE_INVALID' });
    const email = input.email.trim();
    const token = input.token.trim();
    const checked = await checkedAtSource('JIRA', () => connectJira(site, { email, token }));
    const stored: StoredJiraCredential = { kind: 'jira', email, token, route: checked.route };
    return storeSource(ctx, {
        kind: 'JIRA',
        workspaceId: checked.cloudId,
        host: site,
        label: input.label,
        credential: stored,
        secret: token,
        audit: (again) => (again ? 'Connected a Jira site for imports again' : 'Connected a Jira site for imports'),
        metadata: { route: checked.route },
    });
}

/** Ask the source about a credential nobody has stored yet; a refusal is the person's to read. */
export async function checkedAtSource<T>(kind: TrackerKind, ask: () => Promise<T>): Promise<T> {
    try {
        return await ask();
    } catch (err) {
        logger.info('import source check refused', { component: 'pm-imports', sourceKind: kind, code: sourceFailureCode(err) ?? 'ERROR' });
        throw REFUSALS[kind](err);
    }
}

/** What a checked credential is stored as. */
interface CheckedSource {
    kind: TrackerKind;
    /** The source's own id of the site or the workspace: connecting it again takes the new credential. */
    workspaceId: string;
    host: string;
    label: string | null | undefined;
    credential: StoredJiraCredential | StoredLinearCredential;
    /** The token or key itself: its last four characters are the hint. */
    secret: string;
    audit: (again: boolean) => string;
    metadata: Record<string, unknown>;
}

/** Store a source whose credential the source accepted, encrypted; one already connected takes the new credential. */
export async function storeSource(ctx: RequestContext, source: CheckedSource): Promise<ImportSourceDto> {
    const credential = {
        sourceHost: source.host,
        label: sanitizePlainText(source.label ?? '').trim().slice(0, 100) || source.host,
        credentialEncrypted: JSON.stringify(source.credential),
        credentialHint: source.secret.slice(-4),
        connectedByUserId: ctx.userId,
    };
    return runInPmContext(ctx, async (db) => {
        // Whoever is leaving stores no credential behind them.
        await lockActiveMaker(db, ctx);
        const existing = await ImportSourceRepository.liveOf(db, ctx, source.kind, source.workspaceId);
        const id = existing ? await reconnect(db, ctx, existing.id, credential) : await connectFirst(db, ctx, { kind: source.kind, sourceWorkspaceId: source.workspaceId, ...credential });
        const row = await ImportSourceRepository.get(db, ctx, id);
        if (!row) throw internal('A connected source was not found after its write');
        await auditSource(db, ctx, 'IMPORT_SOURCE_CONNECTED', row, existing ? 'updated' : 'created', source.audit(existing !== null), source.metadata);
        return (await dtosOf(db, ctx, [row]))[0]!;
    });
}

async function reconnect(db: PrismaTx, ctx: RequestContext, id: string, credential: Parameters<typeof ImportSourceRepository.replaceCredential>[3]): Promise<string> {
    await ImportSourceRepository.lock(db, ctx, id);
    if (!(await ImportSourceRepository.replaceCredential(db, ctx, id, credential))) throw new ConflictError('The source was removed meanwhile. Connect it again.', { reason: 'SOURCE_REMOVED' });
    return id;
}

/** `ImportSource_one_live_per_source`: two people connecting one site at once leave one of them. */
async function connectFirst(db: PrismaTx, ctx: RequestContext, data: Parameters<typeof ImportSourceRepository.create>[2]): Promise<string> {
    try {
        return (await ImportSourceRepository.create(db, ctx, data)).id;
    } catch (err) {
        if ((err as { code?: string }).code === 'P2002') throw new ConflictError('This site is being connected already.', { reason: 'SOURCE_EXISTS' });
        throw err;
    }
}

/** "Remove" (decision 722): the credential destroyed at once; imports that name the source keep its row. */
export async function removeImportSource(ctx: RequestContext, id: string): Promise<{ removed: true }> {
    await assertCanImport(ctx);
    return runInPmContext(ctx, async (db) => {
        await ImportSourceRepository.lock(db, ctx, id);
        const row = await ImportSourceRepository.get(db, ctx, id);
        if (!row || row.removedAt) throw notFound('Source not found');
        await ImportSourceRepository.remove(db, ctx, id, new Date());
        await auditSource(db, ctx, 'IMPORT_SOURCE_REMOVED', row, 'deleted', 'Removed a connected import source', { reason: 'person' });
        return { removed: true as const };
    });
}

/**
 * A source's connection for a request: its credential decrypted, and the route
 * its token answered on. `null` when the source was removed.
 */
export async function jiraConnectionOf(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, sourceId: string): Promise<JiraConnection | null> {
    const row = await ImportSourceRepository.credentialOf(db, ctx, sourceId);
    if (!row || row.removedAt || !row.credentialEncrypted) return null;
    const c = JSON.parse(row.credentialEncrypted) as StoredJiraCredential;
    return c.kind === 'jira' ? { site: row.sourceHost, cloudId: row.sourceWorkspaceId, route: c.route, credential: { email: c.email, token: c.token } } : null;
}

/** The same of a Linear workspace: its key. */
export async function linearConnectionOf(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, sourceId: string): Promise<LinearConnection | null> {
    const row = await ImportSourceRepository.credentialOf(db, ctx, sourceId);
    if (!row || row.removedAt || !row.credentialEncrypted) return null;
    const c = JSON.parse(row.credentialEncrypted) as StoredLinearCredential;
    return c.kind === 'linear' ? { apiKey: c.apiKey } : null;
}

/** The source was used (a read of it succeeded): the expiry counts from now. */
export async function touchImportSource(ctx: RequestContext, sourceId: string): Promise<void> {
    await runInPmContext(ctx, (db) => ImportSourceRepository.touch(db, ctx, sourceId, new Date()));
}

/** The source refused its credential: marked, so the page asks for a new token. */
export async function markImportSourceRefused(tenantId: string, sourceId: string): Promise<void> {
    const sys = await buildTenantSystemJobContext({ tenantId, job: 'pm-import-source-refused' });
    await runInPmContext(sys, (db) => ImportSourceRepository.markRefused(db, sys, sourceId, new Date()));
}

/** How each tracker's connection is read from its stored credential. */
const CONNECTIONS = { JIRA: jiraConnectionOf, LINEAR: linearConnectionOf } as const;
interface ConnectionOf {
    JIRA: JiraConnection;
    LINEAR: LinearConnection;
}

/** Read from a connected source for the person waiting: the source is touched when it answers, marked when it refuses its credential. */
export async function askSource<K extends TrackerKind, T>(ctx: RequestContext, sourceId: string, kind: K, ask: (conn: ConnectionOf[K]) => Promise<T>): Promise<{ answer: T; source: ImportSourceRow }> {
    const { source, conn } = await runInPmReadContext(ctx, async (db) => ({ source: await ImportSourceRepository.get(db, ctx, sourceId), conn: await CONNECTIONS[kind](db, ctx, sourceId) }));
    if (!source || source.kind !== kind || !conn) throw notFound('Source not found');
    try {
        const answer = await ask(conn as ConnectionOf[K]);
        await touchImportSource(ctx, sourceId);
        return { answer, source };
    } catch (err) {
        if (err instanceof IntegrationAuthError) await markImportSourceRefused(ctx.tenantId, sourceId);
        throw REFUSALS[kind](err);
    }
}

/** What a connected source has to import, at most 500: a Jira site's projects, a Linear workspace's teams. */
export async function readImportSourceCatalogue(ctx: RequestContext, sourceId: string): Promise<{ projects: Array<{ id: string; key: string; name: string }> }> {
    await assertCanImport(ctx);
    const source = await runInPmReadContext(ctx, (db) => ImportSourceRepository.get(db, ctx, sourceId));
    if (!source || source.kind === 'CSV') throw notFound('Source not found');
    assertImportKindOpen(source.kind);
    if (source.kind === 'LINEAR') return { projects: (await askSource(ctx, sourceId, 'LINEAR', listLinearTeams)).answer };
    return { projects: (await askSource(ctx, sourceId, 'JIRA', listJiraProjects)).answer };
}

/** A JQL filter, kept as given: one line, at most 2,000 characters. */
function cleanJql(raw: string | null | undefined): string | null {
    const jql = (raw ?? '').trim();
    if (jql.length > 2_000 || /[\u0000-\u001f]/.test(jql)) throw badRequest('The JQL filter is at most 2,000 characters on one line.', { reason: 'JQL_INVALID' });
    return jql || null;
}

/** The earlier import "Import again" names: completed or undone, of the same Jira project or Linear team. */
async function previousOf(db: PrismaTx, ctx: RequestContext, id: string, source: ImportSourceRow, projectId: string): Promise<WorkImportRow> {
    const previous = await WorkImportRepository.get(db, ctx, id);
    if (!previous) throw notFound('Import not found.');
    const same = previous.sourceKind === source.kind && previous.sourceWorkspaceId === source.sourceWorkspaceId && sourceProjectOf(parseIssueScope(previous)).id === projectId;
    if (!same || (previous.status !== 'COMPLETED' && previous.status !== 'UNDONE')) {
        const details = { reason: 'NOT_IMPORTABLE_AGAIN' };
        if (source.kind === 'LINEAR') throw new ConflictError('Only a completed or undone import of the same Linear team is imported again.', details);
        throw new ConflictError('Only a completed or undone import of the same Jira project is imported again.', details);
    }
    return previous;
}

/**
 * A new import of what `scope` names, its catalogue just read, stored encrypted.
 * "Import again" names the earlier import of the same project or team, whose
 * mapping the new one takes.
 */
export async function createIssueImport(
    ctx: RequestContext,
    source: ImportSourceRow,
    scope: IssueScope,
    opts: { previousImportId: string | null; details: string; metadata: Record<string, unknown> },
): Promise<WorkImportDto> {
    const id = await runInPmContext(ctx, async (db) => {
        const previous = opts.previousImportId ? await previousOf(db, ctx, opts.previousImportId, source, sourceProjectOf(scope).id) : null;
        const mapping = previous ? parseTargetMapping(previous) : null;
        const created = await WorkImportRepository.create(db, ctx, {
            sourceKind: source.kind,
            importSourceId: source.id,
            sourceWorkspaceId: source.sourceWorkspaceId,
            scopeEncrypted: JSON.stringify(scope),
            mappingEncrypted: mapping ? JSON.stringify(mapping) : null,
            csvFileId: null,
            previousImportId: previous?.id ?? null,
        });
        await logEvent(db, ctx, {
            action: 'WORK_IMPORT_CREATED',
            entityType: 'WorkImport',
            entityId: created.id,
            details: opts.details,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkImport', operation: 'created' },
            metadata: { sourceKind: source.kind, importSourceId: source.id, ...opts.metadata, previousImportId: previous?.id ?? null },
        });
        return created.id;
    });
    return getWorkImport(ctx, id);
}

/**
 * A new Jira import of one project (decision 726): the project's catalogue read
 * and stored encrypted in the scope.
 */
export async function createJiraImport(ctx: RequestContext, input: { sourceId: string; projectKey: string; jql?: string | null; previousImportId?: string | null }): Promise<WorkImportDto> {
    await assertCanImport(ctx);
    assertImportKindOpen('JIRA');
    const jql = cleanJql(input.jql);
    const { answer, source } = await askSource(ctx, input.sourceId, 'JIRA', (conn) => readJiraCatalogue(conn, input.projectKey));
    // The custom fields stand beside the catalogue: the page shows them once counted, not the site's whole list (f4).
    const { customFields, ...catalogue } = answer;
    const left = { customFields: customFields.slice(0, JIRA_LIMITS.customFields), customFieldsBeyond: customFields.length > JIRA_LIMITS.customFields };
    return createIssueImport(ctx, source, { kind: 'jira', version: 1, site: source.sourceHost, cloudId: source.sourceWorkspaceId, jql, catalogue, ...left }, {
        previousImportId: input.previousImportId ?? null,
        details: 'Started a Jira import',
        metadata: { statuses: catalogue.statuses.length, types: catalogue.types.length, filtered: jql !== null },
    });
}

/**
 * Nightly, one workspace at a time (decision 722): a live source unused for 30
 * days, with no import of it checking, importing or undoing, is removed and its
 * credential destroyed. It runs while imports are closed too: a stored
 * credential does not wait for a switch.
 */
export async function removeUnusedImportSources(ctx: RequestContext, now: Date = new Date()): Promise<{ removed: number }> {
    const before = new Date(now.getTime() - IMPORT_SOURCE_UNUSED_DAYS * 86_400_000);
    const due = await runInPmContext(ctx, (db) => ImportSourceRepository.unused(db, ctx, before, SOURCES_SHOWN));
    let removed = 0;
    for (const { id } of due) {
        // guardrail-allow: n+1 — one source at a time under its own lock, at most a workspace's fifty.
        const done = await runInPmContext(ctx, async (db) => {
            await ImportSourceRepository.lock(db, ctx, id);
            const row = await ImportSourceRepository.get(db, ctx, id);
            if (!row || row.removedAt || (row.lastUsedAt ?? row.createdAt) >= before || (await ImportSourceRepository.inUse(db, ctx, id))) return false;
            await ImportSourceRepository.remove(db, ctx, id, now);
            await auditSource(db, ctx, 'IMPORT_SOURCE_REMOVED', row, 'deleted', 'Removed an import source unused for 30 days', { reason: 'unused' });
            return true;
        });
        if (done) removed++;
    }
    return { removed };
}

/**
 * A member who leaves takes their token with them (decision 722): the sources
 * they connected are removed and the credentials destroyed, in the transaction
 * that ends their membership (`pm/leaver-access.ts`). An import of theirs in
 * progress stops at its next chunk. Answers which.
 */
export async function removeImportSourcesOfLeaverInTx(db: PrismaTx, ctx: RequestContext, userId: string): Promise<string[]> {
    const removed = await ImportSourceRepository.removeConnectedBy(db, ctx, userId, new Date());
    if (removed.length === 0) return removed;
    await logEvent(db, ctx, {
        action: 'IMPORT_SOURCES_REMOVED_ON_MEMBER_REMOVAL',
        entityType: 'ImportSource',
        entityId: removed.length === 1 ? removed[0]! : ctx.tenantId,
        details: `Removed ${removed.length} import source(s) a member who left had connected`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'ImportSource', operation: 'deleted' },
        // The person, by id only (#5950).
        metadata: { targetUserId: userId, sources: removed },
    });
    return removed;
}
