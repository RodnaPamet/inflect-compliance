/**
 * Connected sources, and making a Jira import from one (Islestone module A39d;
 * Islestone's `usecases/import/import-source.ts`, sub-phase 5.5b, same licensor;
 * its owner decisions 720 to 723 and 726).
 *
 *   - Connect: the act of one who administers the module, a person. The site's
 *     address is checked against `JIRA_SITE_PATTERN` before any request and the
 *     token with `myself` (on the site, else on Atlassian's gateway for a scoped
 *     token), then both are stored encrypted under the workspace's key
 *     (`ImportSource.credentialEncrypted`, the manifest). Connecting a site the
 *     workspace already holds replaces its token.
 *   - Remove: the credential destroyed at once; the row kept for the imports
 *     that name it. Nothing is revoked at Atlassian: an API token is its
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
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { connectJira, JiraScopeTooLargeError, JiraUnreadableError, listJiraProjects, readJiraCatalogue, type JiraConnection } from '@/app-layer/integrations/providers/pm-import/jira';
import { ImportEgressRefusedError, ImportSourceHttpError, ImportSourceUnreachableError } from '@/app-layer/integrations/providers/pm-import/provider-http';
import { assertCanImport } from '@/app-layer/policies/pm/import';
import { ImportSourceRepository, WorkImportRepository, type ImportSourceRow, type WorkImportRow } from '@/app-layer/repositories/pm/ImportRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { normaliseJiraSite } from '@/lib/pm/import/jira-site';
import type { ImportSourceDto, WorkImportDto } from '@/lib/pm/import/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { assertJiraImportsOpen, getWorkImport, parseJiraMapping, parseJiraScope, type JiraScope } from './work-import';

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

/** A source's failure as a code (never the source's body); null for any other error. */
export function sourceFailureCode(err: unknown): string | null {
    if (err instanceof IntegrationAuthError) return 'SOURCE_REFUSED';
    if (err instanceof IntegrationRateLimitedError) return 'SOURCE_RATE_LIMITED';
    if (err instanceof ImportEgressRefusedError) return 'SOURCE_EGRESS_REFUSED';
    if (err instanceof ImportSourceUnreachableError) return 'SOURCE_UNREACHABLE';
    if (err instanceof ImportSourceHttpError) return err.status >= 500 ? 'SOURCE_UNREACHABLE' : err.status === 404 ? 'SOURCE_NOT_FOUND' : 'SOURCE_UNREADABLE';
    if (err instanceof JiraUnreadableError) return 'SOURCE_UNREADABLE';
    if (err instanceof JiraScopeTooLargeError) return 'IMPORT_SCOPE_TOO_LARGE';
    return null;
}

/** A source's failure met while a person waits: a 400, or a 422 for a project too large, with its code. */
function personFacing(err: unknown): unknown {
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
            const { what, count } = err as JiraScopeTooLargeError;
            return new AppError('The Jira project holds more than an import reads.', 'UNPROCESSABLE_ENTITY', 422, true, { reason, what, count });
        }
        default:
            return err;
    }
}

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
    assertJiraImportsOpen();
    const site = normaliseJiraSite(input.site);
    if (!site) throw badRequest('Give the site as <name>.atlassian.net.', { reason: 'SITE_INVALID' });
    const email = input.email.trim();
    const token = input.token.trim();
    let checked: Awaited<ReturnType<typeof connectJira>>;
    try {
        checked = await connectJira(site, { email, token });
    } catch (err) {
        logger.info('import source check refused', { component: 'pm-imports', sourceKind: 'JIRA', code: sourceFailureCode(err) ?? 'ERROR' });
        throw personFacing(err);
    }
    const stored: StoredJiraCredential = { kind: 'jira', email, token, route: checked.route };
    const credential = {
        sourceHost: site,
        label: sanitizePlainText(input.label ?? '').trim().slice(0, 100) || site,
        credentialEncrypted: JSON.stringify(stored),
        credentialHint: token.slice(-4),
        connectedByUserId: ctx.userId,
    };
    return runInPmContext(ctx, async (db) => {
        const existing = await ImportSourceRepository.liveOf(db, ctx, 'JIRA', checked.cloudId);
        const id = existing ? await reconnect(db, ctx, existing.id, credential) : await connectFirst(db, ctx, { kind: 'JIRA', sourceWorkspaceId: checked.cloudId, ...credential });
        const row = await ImportSourceRepository.get(db, ctx, id);
        if (!row) throw internal('A connected source was not found after its write');
        await auditSource(db, ctx, 'IMPORT_SOURCE_CONNECTED', row, existing ? 'updated' : 'created', existing ? 'Connected a Jira site for imports again' : 'Connected a Jira site for imports', { route: checked.route });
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

/** The source was used (a read of it succeeded): the expiry counts from now. */
export async function touchImportSource(ctx: RequestContext, sourceId: string): Promise<void> {
    await runInPmContext(ctx, (db) => ImportSourceRepository.touch(db, ctx, sourceId, new Date()));
}

/** The source refused its credential: marked, so the page asks for a new token. */
export async function markImportSourceRefused(tenantId: string, sourceId: string): Promise<void> {
    const sys = await buildTenantSystemJobContext({ tenantId, job: 'pm-import-source-refused' });
    await runInPmContext(sys, (db) => ImportSourceRepository.markRefused(db, sys, sourceId, new Date()));
}

/** Read from a connected Jira site for the person waiting: the source is touched when it answers, marked when it refuses its token. */
async function askJira<T>(ctx: RequestContext, sourceId: string, ask: (conn: JiraConnection) => Promise<T>): Promise<{ answer: T; source: ImportSourceRow }> {
    const { source, conn } = await runInPmReadContext(ctx, async (db) => ({ source: await ImportSourceRepository.get(db, ctx, sourceId), conn: await jiraConnectionOf(db, ctx, sourceId) }));
    if (!source || source.kind !== 'JIRA' || !conn) throw notFound('Source not found');
    try {
        const answer = await ask(conn);
        await touchImportSource(ctx, sourceId);
        return { answer, source };
    } catch (err) {
        if (err instanceof IntegrationAuthError) await markImportSourceRefused(ctx.tenantId, sourceId);
        throw personFacing(err);
    }
}

/** The site's projects the account can browse, at most 500. */
export async function readImportSourceCatalogue(ctx: RequestContext, sourceId: string): Promise<{ projects: Array<{ id: string; key: string; name: string }> }> {
    await assertCanImport(ctx);
    assertJiraImportsOpen();
    return { projects: (await askJira(ctx, sourceId, listJiraProjects)).answer };
}

/** A JQL filter, kept as given: one line, at most 2,000 characters. */
function cleanJql(raw: string | null | undefined): string | null {
    const jql = (raw ?? '').trim();
    if (jql.length > 2_000 || /[\u0000-\u001f]/.test(jql)) throw badRequest('The JQL filter is at most 2,000 characters on one line.', { reason: 'JQL_INVALID' });
    return jql || null;
}

/** The earlier import "Import again" names: completed or undone, of the same Jira project. */
async function previousOf(db: PrismaTx, ctx: RequestContext, id: string, source: ImportSourceRow, projectId: string): Promise<WorkImportRow> {
    const previous = await WorkImportRepository.get(db, ctx, id);
    if (!previous) throw notFound('Import not found.');
    const same = previous.sourceKind === 'JIRA' && previous.sourceWorkspaceId === source.sourceWorkspaceId && parseJiraScope(previous).catalogue.project.id === projectId;
    if (!same || (previous.status !== 'COMPLETED' && previous.status !== 'UNDONE')) {
        throw new ConflictError('Only a completed or undone import of the same Jira project is imported again.', { reason: 'NOT_IMPORTABLE_AGAIN' });
    }
    return previous;
}

/**
 * A new Jira import of one project (decision 726): the project's catalogue read
 * and stored encrypted in the scope. "Import again" names the earlier import of
 * the same project, whose mapping the new one takes.
 */
export async function createJiraImport(ctx: RequestContext, input: { sourceId: string; projectKey: string; jql?: string | null; previousImportId?: string | null }): Promise<WorkImportDto> {
    await assertCanImport(ctx);
    assertJiraImportsOpen();
    const jql = cleanJql(input.jql);
    const { answer: catalogue, source } = await askJira(ctx, input.sourceId, (conn) => readJiraCatalogue(conn, input.projectKey));
    const id = await runInPmContext(ctx, async (db) => {
        const previous = input.previousImportId ? await previousOf(db, ctx, input.previousImportId, source, catalogue.project.id) : null;
        const scope: JiraScope = { kind: 'jira', version: 1, site: source.sourceHost, cloudId: source.sourceWorkspaceId, jql, catalogue };
        const mapping = previous ? parseJiraMapping(previous) : null;
        const created = await WorkImportRepository.create(db, ctx, {
            sourceKind: 'JIRA',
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
            details: 'Started a Jira import',
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkImport', operation: 'created' },
            metadata: { sourceKind: 'JIRA', importSourceId: source.id, statuses: catalogue.statuses.length, types: catalogue.types.length, filtered: jql !== null, previousImportId: previous?.id ?? null },
        });
        return created.id;
    });
    return getWorkImport(ctx, id);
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
 * they connected are removed and the credentials destroyed, in the removal's
 * transaction. An import of theirs in progress stops at its next chunk.
 */
export async function removeImportSourcesOfRemovedMemberInTx(db: PrismaTx, ctx: RequestContext, member: { membershipId: string; userId: string }): Promise<number> {
    const removed = await ImportSourceRepository.removeConnectedBy(db, ctx, member.userId, new Date());
    if (removed === 0) return 0;
    await logEvent(db, ctx, {
        action: 'IMPORT_SOURCES_REMOVED_ON_MEMBER_REMOVAL',
        entityType: 'TenantMembership',
        entityId: member.membershipId,
        details: `Removed ${removed} import source(s) a removed member connected`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'ImportSource', operation: 'deleted' },
        // The person, by id only (#5950).
        metadata: { targetUserId: member.userId, sourceCount: removed },
    });
    return removed;
}
