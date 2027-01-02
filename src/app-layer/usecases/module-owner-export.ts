/**
 * A workspace owner's export of a module's records (Inflect Business P12.2a).
 *
 * ═══ WHY ═══
 *
 * When the organization's commercial right to a module lapses (read-only),
 * is suspended, or ends, the people who used it lose its routes. The
 * workspace's owner can still take the records away, here, during the term
 * and for the exit window after an end (`exportUntil`), without the module's
 * own routes reopening. The release gate: "A permitted owner can recover data
 * without reopening disabled module routes."
 *
 * ═══ WHO ═══
 *
 * A person holding `admin.tenant_lifecycle` (the workspace's OWNER), never an
 * API key, an agent or a job (403 `MODULE_EXPORT_NEEDS_A_PERSON`, with an
 * `AUTHZ_DENIED` row). The route asks the key first. It does not ask for a seat of
 * the module (decided 2026-12-29): this is the way out with one's own data, it asks the
 * Owner's key, and every page of it is audited.
 *
 * ═══ WHEN ═══
 *
 * `readModuleExportStanding`: the module is released for the workspace, the
 * organization's grant stands, and its term is FULL, READ_ONLY, or ENDED
 * inside the exit window. A revoked grant closes it at once. A module may wait
 * for a deployment switch of its own as well (`ModuleExporter.isOpen`). Asked
 * again on every page, so a window that closes mid-export closes the next page (409
 * `MODULE_EXPORT_CLOSED`, naming the reason).
 *
 * ═══ HOW, AND THE ONE EXCEPTION IT MAKES ═══
 *
 * The records are read by the module's own exporter (the registry in
 * `src/lib/modules/exports.ts`); this file names no module table. A module's
 * rows are behind its RESTRICTIVE `module_visibility` policy, which admits
 * only a transaction whose context holds the module, and an ended module is
 * held by nobody. So this file, and nothing else, builds a context that holds
 * the module to READ, for one transaction that the database itself makes READ
 * ONLY (`runInTenantReadContext`), and hands the exporter only that
 * transaction and the exporter's scope (who is exporting). The context never
 * leaves this file; no key, route, job or tool sees the module held.
 * `tests/guards/module-owner-export-single-seam.test.ts` holds that.
 *
 * ═══ WHAT AN OWNER'S ROLE DOES NOT SHOW (#6956) ═══
 *
 * Payroll, medical, bank and treasury records are reached through keys no role carries,
 * the Owner's included (U20). An exporter names the kinds that hold them
 * (`ModuleExporter.needs`), and such a kind is handed out only to an Owner whose own
 * membership holds every key it asks. They are read from the membership itself, because
 * the request's permissions leave a module's keys out once the module is not held. An
 * Owner may give themselves the access (`setMembershipRestrictedAccess`), in the exit
 * window too, and that is recorded.
 *
 * ═══ AUDITED ═══
 *
 * Every page read writes one `MODULE_RECORDS_EXPORTED` row naming the module,
 * the contract, the kind, how many rows and whether more follow; never a
 * record's content.
 *
 * ═══ FILES (Islestone module 8.1b) ═══
 *
 * A module that keeps files names them in its export, and their own routes close
 * with the module. `exportModuleFile` hands out the bytes of one of them, by the id
 * the export gave it, to the same person, on the same terms and through the same
 * transaction, asked again for each file. Each is one `MODULE_FILE_EXPORTED` row
 * with the file's id, written before the bytes leave.
 */
import type { RequestContext } from '@/app-layer/types';
import { RESTRICTED_PERMISSION_KEYS, type PermissionSet, type RestrictedPermissionKey } from '@/lib/permissions';
import { runInTenantReadContext } from '@/lib/db-context';
import { ConflictError, badRequest, forbidden, notFound } from '@/lib/errors/types';
import { appendAuditEntry } from '@/lib/audit';
import { GRANTED_MODULES, MODULE_ROW_READ_KEYS, type GrantedModuleId } from '@/lib/modules/gate';
import { moduleExporter } from '@/lib/modules/exports';
import type { ModuleExportedBytes, ModuleExporter } from '@/lib/modules/export-types';
import type { PrismaTx } from '@/lib/db-context';
import { readModuleExportStanding, type ModuleExportRefusal, type ModuleExportStanding } from '@/lib/server/module-grants.server';
import type { CommercialPhase } from '@/lib/billing/module-plans';
import { logEvent } from '../events/audit';

/** Rows in one page of an export. */
export const MODULE_EXPORT_PAGE_SIZE = 200;

export const MODULE_EXPORT_NEEDS_A_PERSON = 'MODULE_EXPORT_NEEDS_A_PERSON';
export const MODULE_EXPORT_CLOSED = 'MODULE_EXPORT_CLOSED';
export const MODULE_EXPORT_NOTHING_TO_EXPORT = 'MODULE_EXPORT_NOTHING_TO_EXPORT';
export const MODULE_EXPORT_NEEDS_RESTRICTED_ACCESS = 'MODULE_EXPORT_NEEDS_RESTRICTED_ACCESS';

/** A kind the owner cannot take away yet, and the access they still need for it. */
export interface WithheldExportKind {
    readonly kind: string;
    readonly needs: readonly RestrictedPermissionKey[];
}

/** The owner's own membership, whose restricted access they can change beside the export. */
export interface OwnRestrictedAccess {
    readonly membershipId: string;
    readonly email: string;
    readonly held: readonly RestrictedPermissionKey[];
}

export type ModuleExportStatus =
    | {
          readonly module: GrantedModuleId;
          readonly open: true;
          readonly phase: CommercialPhase;
          /** In the exit window after a plan's end: when it closes. */
          readonly until?: string;
          readonly contract: string | null;
          readonly kinds: readonly string[];
          /** The kind whose files can be fetched too, each by its row's id; `null` when the module keeps none. */
          readonly filesKind: string | null;
          /** The kinds a page is refused for, because the owner lacks a restricted key. */
          readonly withheld: readonly WithheldExportKind[];
          /** `null` when no kind asks for such a key, or the person may not give one. */
          readonly ownAccess: OwnRestrictedAccess | null;
      }
    | {
          readonly module: GrantedModuleId;
          readonly open: false;
          readonly reason: ModuleExportRefusal;
          /** The restricted access that the owner still holds and may take back. */
          readonly ownAccess?: OwnRestrictedAccess;
      };

export interface ModuleExportPageResult {
    readonly contract: string;
    readonly module: GrantedModuleId;
    readonly kind: string;
    readonly phase: CommercialPhase;
    readonly exportedAt: string;
    readonly rows: readonly Record<string, unknown>[];
    readonly nextCursor: string | null;
}

/** The module named in the path, or a 404 for a name that is no module. */
export function parseExportModule(value: string): GrantedModuleId {
    const upper = value.toUpperCase();
    const found = GRANTED_MODULES.find((m) => m === upper);
    if (!found) throw notFound('Not Found');
    return found;
}

/** An export refused to somebody, on the audit trail. */
async function recordRefusal(ctx: RequestContext, moduleId: GrantedModuleId, reason: string, more: Readonly<Record<string, unknown>> = {}): Promise<void> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.actorType ?? 'USER',
        entity: 'Tenant',
        entityId: ctx.tenantId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', event: 'authz_denied', reason, module: moduleId, ...more },
        metadataJson: { role: ctx.role, reason },
    }).catch(() => undefined);
}

async function assertExportingPerson(ctx: RequestContext, moduleId: GrantedModuleId): Promise<void> {
    if (ctx.appPermissions?.admin?.tenant_lifecycle !== true) {
        throw forbidden('Only the workspace’s owner can export a module’s records.', { reason: 'MODULE_EXPORT_NEEDS_OWNER' });
    }
    const isPerson = !ctx.apiKeyId && !ctx.agentId && (ctx.actorType === undefined || ctx.actorType === 'USER');
    if (isPerson) return;
    await recordRefusal(ctx, moduleId, MODULE_EXPORT_NEEDS_A_PERSON);
    throw forbidden('A module’s records are exported by a person, not a key, agent or job.', {
        reason: MODULE_EXPORT_NEEDS_A_PERSON,
    });
}

/**
 * The context the exporter's one transaction runs under: the caller's own,
 * holding `moduleId` to READ and nothing else more. Never returned.
 */
function exportReadContext(ctx: RequestContext, moduleId: GrantedModuleId): RequestContext {
    const readKey = MODULE_ROW_READ_KEYS[moduleId][0];
    let appPermissions = ctx.appPermissions;
    if (readKey) {
        const [domain, key] = readKey.split('.');
        const current = (ctx.appPermissions as unknown as Record<string, Record<string, boolean> | undefined>)[domain] ?? {};
        appPermissions = { ...ctx.appPermissions, [domain]: { ...current, [key]: true } } as unknown as PermissionSet;
    }
    return { ...ctx, heldModules: [moduleId], readOnlyModules: [moduleId], appPermissions };
}

/** The one place that context is used: a READ ONLY transaction, handed to the module's own exporter. */
function inExport<T>(ctx: RequestContext, moduleId: GrantedModuleId, work: (db: PrismaTx) => Promise<T>, options?: { timeout?: number }): Promise<T> {
    return runInTenantReadContext(exportReadContext(ctx, moduleId), work, options);
}

/**
 * The same read, for a one-person export (F4): each module's exporter reads
 * what it holds about the person in a READ ONLY transaction that holds that
 * module and nothing more (`usecases/person-export/module-sections.ts`).
 */
export function inPersonExportRead<T>(ctx: RequestContext, moduleId: GrantedModuleId, work: (db: PrismaTx) => Promise<T>): Promise<T> {
    return inExport(ctx, moduleId, work, { timeout: 60_000 });
}

/** The standing of the module, and the switch its own exporter waits for. */
async function standingOf(tenantId: string, moduleId: GrantedModuleId, exporter: ModuleExporter | null): Promise<ModuleExportStanding> {
    if (exporter?.isOpen && !(await exporter.isOpen())) return { open: false, reason: 'MODULE_EXPORT_NOT_RELEASED' };
    return readModuleExportStanding(tenantId, moduleId);
}

/** The person's own membership and the restricted keys it holds; none once it is no longer active. */
async function ownRestrictedAccess(ctx: RequestContext): Promise<OwnRestrictedAccess | null> {
    const membership = await runInTenantReadContext(ctx, (db) =>
        db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId: ctx.userId, status: 'ACTIVE' },
            select: { id: true, restrictedAccess: true, user: { select: { email: true } } },
        }),
    );
    if (!membership) return null;
    return { membershipId: membership.id, email: membership.user.email, held: RESTRICTED_PERMISSION_KEYS.filter((k) => membership.restrictedAccess.includes(k)) };
}

/** The keys a kind asks for that `own` does not hold. */
function missingFor(exporter: ModuleExporter, kind: string, own: OwnRestrictedAccess | null): RestrictedPermissionKey[] {
    return (exporter.needs?.[kind] ?? []).filter((key) => !own?.held.includes(key));
}

/** Refuse a kind the owner's own membership does not reach, and record it. */
async function assertKindReached(ctx: RequestContext, moduleId: GrantedModuleId, exporter: ModuleExporter, kind: string): Promise<void> {
    if (!exporter.needs?.[kind]) return;
    const needs = missingFor(exporter, kind, await ownRestrictedAccess(ctx));
    if (needs.length === 0) return;
    await recordRefusal(ctx, moduleId, MODULE_EXPORT_NEEDS_RESTRICTED_ACCESS, { kind, needs });
    throw forbidden('These records need access that no role carries, not even an owner’s. An owner can give it to a member.', {
        reason: MODULE_EXPORT_NEEDS_RESTRICTED_ACCESS,
        needs,
    });
}

/**
 * Whether the workspace's owner could export the module's records now. Asked where an
 * owner gives restricted access, which the exit window needs although the module is gone.
 */
export async function isModuleExportOpen(tenantId: string, moduleId: GrantedModuleId): Promise<boolean> {
    return (await standingOf(tenantId, moduleId, moduleExporter(moduleId))).open;
}

/** Whether the owner may export `moduleId` now, and what an export holds. */
export async function readModuleExportStatus(ctx: RequestContext, moduleIdValue: string): Promise<ModuleExportStatus> {
    const moduleId = parseExportModule(moduleIdValue);
    await assertExportingPerson(ctx, moduleId);
    const exporter = moduleExporter(moduleId);
    const standing = await standingOf(ctx.tenantId, moduleId, exporter);
    const own = exporter?.needs ? await ownRestrictedAccess(ctx) : null;
    const mayGive = ctx.role === 'OWNER' && ctx.appPermissions?.admin?.owner_management === true;
    if (!standing.open) return { module: moduleId, open: false, reason: standing.reason, ...(mayGive && own && own.held.length > 0 && { ownAccess: own }) };
    return {
        module: moduleId,
        open: true,
        phase: standing.phase,
        ...(standing.until ? { until: standing.until.toISOString() } : {}),
        contract: exporter?.contract ?? null,
        kinds: exporter?.kinds ?? [],
        filesKind: exporter?.files && (await exporter.files.isOpen()) ? exporter.files.kind : null,
        withheld: (exporter?.kinds ?? []).flatMap((kind) => {
            const needs = exporter ? missingFor(exporter, kind, own) : [];
            return needs.length > 0 ? [{ kind, needs }] : [];
        }),
        ownAccess: mayGive ? own : null,
    };
}

/** The phase of an open export, or the 409 that says why it is closed. */
async function assertExportOpen(tenantId: string, moduleId: GrantedModuleId, exporter: ModuleExporter): Promise<CommercialPhase> {
    const standing = await standingOf(tenantId, moduleId, exporter);
    if (standing.open) return standing.phase;
    throw new ConflictError('This module’s records cannot be exported now.', {
        reason: MODULE_EXPORT_CLOSED,
        standing: standing.reason,
    });
}

function assertCursor(cursor: string | null): void {
    if (cursor !== null && (cursor.length === 0 || cursor.length > 64)) {
        throw badRequest('The cursor is not one this export gave.', { reason: 'MODULE_EXPORT_BAD_CURSOR' });
    }
}

/** One page of one kind of the module's records, as the owner may see them. */
export async function exportModuleRecordsPage(
    ctx: RequestContext,
    moduleIdValue: string,
    kind: string,
    cursor: string | null,
): Promise<ModuleExportPageResult> {
    const moduleId = parseExportModule(moduleIdValue);
    await assertExportingPerson(ctx, moduleId);
    assertCursor(cursor);
    const exporter: ModuleExporter | null = moduleExporter(moduleId);
    if (!exporter) {
        throw new ConflictError('This module has no records to export.', { reason: MODULE_EXPORT_NOTHING_TO_EXPORT });
    }
    if (!exporter.kinds.includes(kind)) {
        throw badRequest('Name one of the kinds this export holds.', { reason: 'MODULE_EXPORT_UNKNOWN_KIND', kinds: exporter.kinds });
    }
    const phase = await assertExportOpen(ctx.tenantId, moduleId, exporter);
    await assertKindReached(ctx, moduleId, exporter, kind);

    // The audit row is written on its own connection (`appendAuditEntry`), so
    // the READ ONLY transaction does not stop it; it names the page, never a row.
    const page = await inExport(ctx, moduleId, async (db) => {
        const read = await exporter.readPage(db, { tenantId: ctx.tenantId, userId: ctx.userId }, kind, cursor, MODULE_EXPORT_PAGE_SIZE);
        await logEvent(db, ctx, {
            action: 'MODULE_RECORDS_EXPORTED',
            entityType: 'Tenant',
            entityId: ctx.tenantId,
            details: 'Module records exported',
            detailsJson: {
                category: 'data_lifecycle',
                event: 'module_records_exported',
                module: moduleId,
                contract: exporter.contract,
                kind,
                rows: read.rows.length,
                more: read.nextCursor !== null,
                phase,
            },
        });
        return read;
    });

    return {
        contract: exporter.contract,
        module: moduleId,
        kind,
        phase,
        exportedAt: new Date().toISOString(),
        rows: page.rows,
        nextCursor: page.nextCursor,
    };
}

/** The bytes of one file the module's export names, for the owner to take away. */
export async function exportModuleFile(ctx: RequestContext, moduleIdValue: string, fileId: string): Promise<ModuleExportedBytes> {
    const moduleId = parseExportModule(moduleIdValue);
    await assertExportingPerson(ctx, moduleId);
    const exporter = moduleExporter(moduleId);
    const files = exporter?.files;
    if (!exporter || !files || !(await files.isOpen())) throw noSuchFile();
    const phase = await assertExportOpen(ctx.tenantId, moduleId, exporter);
    await assertKindReached(ctx, moduleId, exporter, files.kind);

    const file = await inExport(ctx, moduleId, async (db) => {
        const found = await files.find(db, { tenantId: ctx.tenantId, userId: ctx.userId }, fileId);
        if (!found) throw noSuchFile();
        await logEvent(db, ctx, {
            action: 'MODULE_FILE_EXPORTED',
            entityType: 'Tenant',
            entityId: ctx.tenantId,
            details: 'A file of a module was exported',
            detailsJson: {
                category: 'data_lifecycle',
                event: 'module_file_exported',
                module: moduleId,
                contract: exporter.contract,
                kind: files.kind,
                fileId,
                phase,
            },
        });
        return found;
    });
    return file.read();
}

const noSuchFile = () => notFound('This export names no such file.', { reason: 'MODULE_EXPORT_NO_SUCH_FILE' });
