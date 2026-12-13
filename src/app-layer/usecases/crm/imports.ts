/**
 * CRM CSV import (Inflect Business P03.3): staging, mapping (the dry run),
 * review and the reject list. Committing and reversing are in
 * `import-commit.ts`. Every act asks the CRM module and `crm.import` first.
 *
 * The flow:
 *   1. STAGE a file under a stable import key. The file is read (encoding
 *      detected or named, delimiter detected or named) and every row is kept
 *      as received, encrypted. The same key with the same file returns the
 *      same import; another file under the key is a 409.
 *   2. MAP its columns to fields (a person confirms the suggestion). Mapping
 *      plans every row, which is the dry run: what will be created, what
 *      matches an existing record, what waits for a decision, and what is
 *      rejected and why. Mapping again replans from the staged rows and
 *      discards earlier decisions.
 *   3. DECIDE the rows that wait: a new record, the same as a suggested
 *      record, the same as another row of the file, or skip.
 *   4. COMMIT in chunks a caller can resume (`import-commit.ts`).
 *
 * An import never records consent. A column that reads like consent cannot
 * be mapped as the opt-out (`checkImportMapping`); an opt-out becomes a
 * withdrawal at commit; nothing becomes a grant.
 */
import { createHash } from 'node:crypto';
import type { CrmImportKind, CrmImportRowStatus, CrmImportStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { csvForLocale, toCsv } from '@/lib/csv/format-csv';
import {
    CRM_IMPORT_DELIMITERS,
    CRM_IMPORT_ENCODINGS,
    readImportFile,
    type CrmImportDelimiter,
    type CrmImportEncoding,
} from '@/lib/crm/import-file';
import {
    checkImportMapping,
    CRM_IMPORT_KINDS,
    suggestImportMapping,
    type CrmImportMapping,
} from '@/lib/crm/import-fields';
import { jurisdictionCode } from '@/lib/crm/normalize';
import { assertCrm, visiblePersonWhere, visibleRecordWhere } from './policy';
import { planCrmImport } from './import-plan';
import { pageSize, staleVersion } from './records';

/** The stable key a caller names an import by. */
const IMPORT_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$/;
/** A source's code, as the team names it. */
const SOURCE_CODE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** A transaction that writes a whole file's rows. */
export const CRM_IMPORT_TX = { timeout: 60_000, maxWait: 10_000 } as const;

export const batchSelect = {
    id: true,
    kind: true,
    status: true,
    importKey: true,
    sourceCode: true,
    encoding: true,
    delimiter: true,
    headersJson: true,
    mappingJson: true,
    defaultJurisdiction: true,
    rowCount: true,
    createdByUserId: true,
    committedByUserId: true,
    committedAt: true,
    pausedAt: true,
    reversedAt: true,
    reversedByUserId: true,
    version: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.CrmImportBatchSelect;

export type CrmImportBatchRow = Prisma.CrmImportBatchGetPayload<{ select: typeof batchSelect }>;

export interface CrmImportCounts {
    byStatus: Record<CrmImportRowStatus, number>;
    /** Rows that will create a record (READY and planned CREATE). */
    toCreate: number;
    /** Rows that will attach to an existing record (READY and planned MATCH, or the same as an earlier row). */
    toMatch: number;
}

export interface CrmImportView {
    id: string;
    kind: CrmImportKind;
    status: CrmImportStatus;
    /** True while a reversal has begun and not finished. */
    reversing: boolean;
    importKey: string;
    sourceCode: string;
    encoding: string;
    delimiter: string;
    headers: string[];
    mapping: CrmImportMapping | null;
    /** The mapping suggested from the headers, for a person to confirm. */
    suggestedMapping: CrmImportMapping;
    defaultJurisdiction: string | null;
    rowCount: number;
    counts: CrmImportCounts;
    version: number;
    createdByUserId: string | null;
    committedAt: Date | null;
    pausedAt: Date | null;
    reversedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

function headersOf(batch: { headersJson: Prisma.JsonValue }): string[] {
    return Array.isArray(batch.headersJson) ? batch.headersJson.map((h) => String(h)) : [];
}

export function mappingOf(batch: { mappingJson: Prisma.JsonValue | null }): CrmImportMapping | null {
    const raw = batch.mappingJson;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out: CrmImportMapping = {};
    for (const [field, column] of Object.entries(raw)) {
        if (typeof column === 'number') (out as Record<string, number>)[field] = column;
    }
    return out;
}

/** A batch's stored file shape, as `readImportRow` needs it. */
export function batchShape(batch: CrmImportBatchRow): {
    kind: CrmImportKind;
    headers: string[];
    mapping: CrmImportMapping;
    defaultJurisdiction: string | null;
} {
    const mapping = mappingOf(batch);
    if (!mapping) throw badRequest('Map the columns first.', { reason: 'CRM_IMPORT_NOT_MAPPED' });
    return { kind: batch.kind, headers: headersOf(batch), mapping, defaultJurisdiction: batch.defaultJurisdiction };
}

export function cellsOf(stagedCells: string): string[] {
    try {
        const parsed: unknown = JSON.parse(stagedCells);
        return Array.isArray(parsed) ? parsed.map((c) => String(c)) : [];
    } catch {
        return [];
    }
}

async function countsOf(db: PrismaTx, ctx: RequestContext, batchId: string): Promise<CrmImportCounts> {
    const groups = await db.crmImportRow.groupBy({
        by: ['status', 'plan', 'matchBasis'],
        where: { tenantId: ctx.tenantId, batchId },
        _count: { _all: true },
    });
    const byStatus: Record<CrmImportRowStatus, number> = {
        STAGED: 0,
        REJECTED: 0,
        READY: 0,
        NEEDS_REVIEW: 0,
        SKIPPED: 0,
        COMMITTED: 0,
    };
    let toCreate = 0;
    let toMatch = 0;
    for (const g of groups) {
        byStatus[g.status] += g._count._all;
        if (g.status !== 'READY') continue;
        // A row decided to be the same as an earlier row becomes that row's record.
        if (g.plan === 'MATCH' || g.matchBasis === 'SAME_AS_LINE') toMatch += g._count._all;
        else if (g.plan === 'CREATE') toCreate += g._count._all;
    }
    return { byStatus, toCreate, toMatch };
}

async function viewOf(db: PrismaTx, ctx: RequestContext, batch: CrmImportBatchRow): Promise<CrmImportView> {
    const headers = headersOf(batch);
    return {
        id: batch.id,
        kind: batch.kind,
        status: batch.status,
        reversing: batch.status !== 'REVERSED' && batch.reversedByUserId !== null,
        importKey: batch.importKey,
        sourceCode: batch.sourceCode,
        encoding: batch.encoding,
        delimiter: batch.delimiter,
        headers,
        mapping: mappingOf(batch),
        suggestedMapping: suggestImportMapping(batch.kind, headers),
        defaultJurisdiction: batch.defaultJurisdiction,
        rowCount: batch.rowCount,
        counts: await countsOf(db, ctx, batch.id),
        version: batch.version,
        createdByUserId: batch.createdByUserId,
        committedAt: batch.committedAt,
        pausedAt: batch.pausedAt,
        reversedAt: batch.reversedAt,
        createdAt: batch.createdAt,
        updatedAt: batch.updatedAt,
    };
}

export async function readBatch(db: PrismaTx, ctx: RequestContext, batchId: string): Promise<CrmImportBatchRow> {
    const batch = await db.crmImportBatch.findFirst({ where: { id: batchId, tenantId: ctx.tenantId }, select: batchSelect });
    if (!batch) throw notFound('Import not found.', { reason: 'CRM_IMPORT_NOT_FOUND' });
    return batch;
}

/** Serialise every act on one import. */
export async function lockBatch(db: PrismaTx, ctx: RequestContext, batchId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-import-batch:${ctx.tenantId}:${batchId}`);
}

function refuseState(batch: CrmImportBatchRow, allowed: readonly CrmImportStatus[]): void {
    if (!allowed.includes(batch.status) || (batch.reversedByUserId !== null && batch.status !== 'REVERSED')) {
        throw new ConflictError('This import cannot do that in its current state.', {
            reason: 'CRM_IMPORT_STATE',
            status: batch.status,
        });
    }
}

export interface StageCrmImportInput {
    importKey: string;
    kind: CrmImportKind;
    sourceCode: string;
    bytes: Uint8Array;
    encoding?: CrmImportEncoding;
    delimiter?: CrmImportDelimiter;
}

/**
 * Stage a file. The same key with the same file, kind, source and reading
 * returns the import it made (`replayed`); any other input under the key is
 * a 409, and nothing is written.
 */
export async function stageCrmImport(
    ctx: RequestContext,
    input: StageCrmImportInput,
): Promise<{ batch: CrmImportView; replayed: boolean; encodingCertain: boolean }> {
    await assertCrm(ctx, 'import', 'CrmImportBatch');
    if (typeof input.importKey !== 'string' || !IMPORT_KEY.test(input.importKey)) {
        throw badRequest('An import key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_IMPORT_KEY_INVALID' });
    }
    if (!(CRM_IMPORT_KINDS as readonly string[]).includes(input.kind)) {
        throw badRequest('That is not an import kind.', { reason: 'CRM_IMPORT_KIND_INVALID' });
    }
    if (typeof input.sourceCode !== 'string' || !SOURCE_CODE.test(input.sourceCode)) {
        throw badRequest('A source code is lower-case letters, digits, - or _.', { reason: 'CRM_IMPORT_SOURCE_INVALID' });
    }
    if (input.encoding !== undefined && !(CRM_IMPORT_ENCODINGS as readonly string[]).includes(input.encoding)) {
        throw badRequest('That encoding is not supported.', { reason: 'CRM_IMPORT_ENCODING_INVALID' });
    }
    if (input.delimiter !== undefined && !(CRM_IMPORT_DELIMITERS as readonly string[]).includes(input.delimiter)) {
        throw badRequest('That delimiter is not supported.', { reason: 'CRM_IMPORT_DELIMITER_INVALID' });
    }
    const read = readImportFile(input.bytes, { encoding: input.encoding, delimiter: input.delimiter });
    if (!read.ok) throw badRequest('The file cannot be imported.', { reason: read.reason });
    const file = read.file;
    const fileHash = createHash('sha256').update(input.bytes).digest('hex');

    return runInTenantContext(
        ctx,
        async (db) => {
            await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-import-key:${ctx.tenantId}:${input.importKey}`);
            const existing = await db.crmImportBatch.findFirst({
                where: { tenantId: ctx.tenantId, importKey: input.importKey },
                select: { ...batchSelect, fileHash: true },
            });
            if (existing) {
                const same =
                    existing.fileHash === fileHash &&
                    existing.kind === input.kind &&
                    existing.sourceCode === input.sourceCode &&
                    existing.encoding === file.encoding &&
                    existing.delimiter === file.delimiter;
                if (!same) {
                    throw new ConflictError('That import key was used for another file.', { reason: 'CRM_IMPORT_KEY_REUSED' });
                }
                return { batch: await viewOf(db, ctx, existing), replayed: true, encodingCertain: file.encodingCertain };
            }
            const batch = await db.crmImportBatch.create({
                data: {
                    tenantId: ctx.tenantId,
                    kind: input.kind,
                    importKey: input.importKey,
                    fileHash,
                    sourceCode: input.sourceCode,
                    encoding: file.encoding,
                    delimiter: file.delimiter,
                    headersJson: file.headers,
                    rowCount: file.rows.length,
                    createdByUserId: ctx.userId,
                },
                select: batchSelect,
            });
            await db.crmImportRow.createMany({
                data: file.rows.map((r) => ({
                    tenantId: ctx.tenantId,
                    batchId: batch.id,
                    lineNumber: r.line,
                    stagedCells: JSON.stringify(r.cells),
                })),
            });
            await logEvent(db, ctx, {
                action: 'CRM_IMPORT_STAGED',
                entityType: 'CrmImportBatch',
                entityId: batch.id,
                details: 'Import file staged',
                detailsJson: {
                    category: 'custom',
                    event: 'crm_import_staged',
                    kind: input.kind,
                    sourceCode: input.sourceCode,
                    rows: file.rows.length,
                    encoding: file.encoding,
                },
            });
            return { batch: await viewOf(db, ctx, batch), replayed: false, encodingCertain: file.encodingCertain };
        },
        CRM_IMPORT_TX,
    );
}

export interface MapCrmImportInput {
    expectedVersion: number;
    mapping: Record<string, unknown>;
    defaultJurisdiction?: string | null;
}

/**
 * Map the columns and plan every row: the dry run. Planning again discards
 * earlier decisions, since a new mapping can change what a row is.
 */
export async function mapCrmImport(
    ctx: RequestContext,
    batchId: string,
    input: MapCrmImportInput,
): Promise<{ batch: CrmImportView; similarityPoolTruncated: boolean }> {
    await assertCrm(ctx, 'import', 'CrmImportBatch', batchId);
    let defaultJurisdiction: string | null = null;
    if (input.defaultJurisdiction) {
        defaultJurisdiction = jurisdictionCode(input.defaultJurisdiction);
        if (!defaultJurisdiction) throw badRequest('That is not a country code.', { reason: 'CRM_JURISDICTION_INVALID' });
    }
    return runInTenantContext(
        ctx,
        async (db) => {
            await lockBatch(db, ctx, batchId);
            const batch = await readBatch(db, ctx, batchId);
            if (batch.version !== input.expectedVersion) throw staleVersion('CrmImportBatch', batch.version);
            refuseState(batch, ['STAGED', 'READY']);
            const headers = headersOf(batch);
            const checked = checkImportMapping(batch.kind, headers, input.mapping ?? {});
            if (!checked.ok) {
                throw badRequest('The column mapping cannot be used.', { reason: checked.reason, field: checked.field ?? null });
            }
            const staged = await db.crmImportRow.findMany({
                where: { tenantId: ctx.tenantId, batchId },
                select: { lineNumber: true, stagedCells: true },
                orderBy: { lineNumber: 'asc' },
                take: batch.rowCount,
            });
            const rows = staged.map((r) => ({ lineNumber: r.lineNumber, cells: cellsOf(r.stagedCells) }));
            const plan = await planCrmImport(db, ctx, {
                kind: batch.kind,
                sourceCode: batch.sourceCode,
                headers,
                mapping: checked.mapping,
                defaultJurisdiction,
                rows,
            });
            // Replace the rows with their plans: two statements, not one per row.
            await db.crmImportRow.deleteMany({ where: { tenantId: ctx.tenantId, batchId } });
            await db.crmImportRow.createMany({
                data: staged.map((r) => {
                    const p = plan.rows.get(r.lineNumber);
                    return {
                        tenantId: ctx.tenantId,
                        batchId,
                        lineNumber: r.lineNumber,
                        stagedCells: r.stagedCells,
                        status: p?.status ?? 'REJECTED',
                        rowKey: p?.rowKey ?? null,
                        plan: p?.plan ?? null,
                        rejectReason: p ? p.rejectReason : 'TOO_MANY_CELLS',
                        matchBasis: p?.matchBasis ?? null,
                        targetAccountId: p?.targetAccountId ?? null,
                        targetPersonId: p?.targetPersonId ?? null,
                        linkAccountId: p?.linkAccountId ?? null,
                        suggestedIds: p?.suggestedIds ?? [],
                        sameAsLine: p?.sameAsLine ?? null,
                    };
                }),
            });
            const updated = await db.crmImportBatch.update({
                where: { id: batchId },
                data: {
                    status: 'READY',
                    mappingJson: checked.mapping as Prisma.InputJsonValue,
                    defaultJurisdiction,
                    version: { increment: 1 },
                },
                select: batchSelect,
            });
            const view = await viewOf(db, ctx, updated);
            await logEvent(db, ctx, {
                action: 'CRM_IMPORT_MAPPED',
                entityType: 'CrmImportBatch',
                entityId: batchId,
                details: 'Import columns mapped and rows planned',
                detailsJson: {
                    category: 'custom',
                    event: 'crm_import_mapped',
                    fields: Object.keys(checked.mapping).sort(),
                    toCreate: view.counts.toCreate,
                    toMatch: view.counts.toMatch,
                    needsReview: view.counts.byStatus.NEEDS_REVIEW,
                    rejected: view.counts.byStatus.REJECTED,
                },
            });
            return { batch: view, similarityPoolTruncated: plan.similarityPoolTruncated };
        },
        CRM_IMPORT_TX,
    );
}

/** One import, with its counts. */
export async function getCrmImport(ctx: RequestContext, batchId: string): Promise<CrmImportView> {
    await assertCrm(ctx, 'import', 'CrmImportBatch', batchId);
    return runInTenantContext(ctx, async (db) => viewOf(db, ctx, await readBatch(db, ctx, batchId)));
}

export interface CrmImportListItem {
    id: string;
    kind: CrmImportKind;
    status: CrmImportStatus;
    importKey: string;
    sourceCode: string;
    rowCount: number;
    createdByUserId: string | null;
    createdAt: Date;
    committedAt: Date | null;
    reversedAt: Date | null;
}

/** The workspace's imports, newest first. */
export async function listCrmImports(
    ctx: RequestContext,
    input: { limit?: number; cursor?: string } = {},
): Promise<{ items: CrmImportListItem[]; nextCursor: string | null }> {
    await assertCrm(ctx, 'import', 'CrmImportBatch');
    const take = pageSize(input.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmImportBatch.findMany({
            where: { tenantId: ctx.tenantId },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
            select: {
                id: true,
                kind: true,
                status: true,
                importKey: true,
                sourceCode: true,
                rowCount: true,
                createdByUserId: true,
                createdAt: true,
                committedAt: true,
                reversedAt: true,
            },
        });
        const items = rows.slice(0, take);
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

export interface CrmImportRecordRef {
    id: string;
    name: string;
}

export interface CrmImportRowView {
    id: string;
    lineNumber: number;
    /** The row's cells as received. */
    cells: string[];
    status: CrmImportRowStatus;
    plan: 'CREATE' | 'MATCH' | null;
    rejectReason: string | null;
    matchBasis: string | null;
    /** The record the row matches, or the record it became. Null when the caller cannot see it. */
    target: CrmImportRecordRef | null;
    /** The account a person row is put at. */
    linkAccount: CrmImportRecordRef | null;
    /** Records to consider, the caller's visible ones only. */
    suggestions: CrmImportRecordRef[];
    sameAsLine: number | null;
    decided: boolean;
}

/** An import's rows, in file order, optionally of one status. */
export async function listCrmImportRows(
    ctx: RequestContext,
    batchId: string,
    input: { status?: CrmImportRowStatus; limit?: number; cursor?: number } = {},
): Promise<{ items: CrmImportRowView[]; nextCursor: number | null }> {
    await assertCrm(ctx, 'import', 'CrmImportBatch', batchId);
    const take = pageSize(input.limit);
    return runInTenantContext(ctx, async (db) => {
        const batch = await readBatch(db, ctx, batchId);
        const rows = await db.crmImportRow.findMany({
            where: {
                tenantId: ctx.tenantId,
                batchId,
                ...(input.status ? { status: input.status } : {}),
                ...(input.cursor !== undefined ? { lineNumber: { gt: input.cursor } } : {}),
            },
            orderBy: { lineNumber: 'asc' },
            take: take + 1,
            select: {
                id: true,
                lineNumber: true,
                stagedCells: true,
                status: true,
                plan: true,
                rejectReason: true,
                matchBasis: true,
                targetAccountId: true,
                targetPersonId: true,
                linkAccountId: true,
                suggestedIds: true,
                sameAsLine: true,
                decidedAt: true,
            },
        });
        const page = rows.slice(0, take);
        const people = batch.kind === 'PEOPLE';
        const accountIds = new Set<string>();
        const personIds = new Set<string>();
        for (const r of page) {
            if (r.targetAccountId) accountIds.add(r.targetAccountId);
            if (r.linkAccountId) accountIds.add(r.linkAccountId);
            if (r.targetPersonId) personIds.add(r.targetPersonId);
            for (const id of r.suggestedIds) (people ? personIds : accountIds).add(id);
        }
        const accounts = accountIds.size
            ? await db.crmAccount.findMany({
                  where: { tenantId: ctx.tenantId, id: { in: [...accountIds] }, ...visibleRecordWhere(ctx) },
                  select: { id: true, name: true },
                  take: accountIds.size,
              })
            : [];
        const persons = personIds.size
            ? await db.crmPerson.findMany({
                  where: { tenantId: ctx.tenantId, id: { in: [...personIds] }, ...visiblePersonWhere(ctx) },
                  select: { id: true, fullName: true },
                  take: personIds.size,
              })
            : [];
        const accountName = new Map(accounts.map((a) => [a.id, a.name]));
        const personName = new Map(persons.map((p) => [p.id, p.fullName]));
        const ref = (id: string | null, names: Map<string, string>): CrmImportRecordRef | null => {
            if (!id) return null;
            const name = names.get(id);
            return name === undefined ? null : { id, name };
        };
        const items = page.map<CrmImportRowView>((r) => ({
            id: r.id,
            lineNumber: r.lineNumber,
            cells: cellsOf(r.stagedCells),
            status: r.status,
            plan: r.plan,
            rejectReason: r.rejectReason,
            matchBasis: r.matchBasis,
            target: people ? ref(r.targetPersonId, personName) : ref(r.targetAccountId, accountName),
            linkAccount: ref(r.linkAccountId, accountName),
            suggestions: r.suggestedIds
                .map((id) => ref(id, people ? personName : accountName))
                .filter((x): x is CrmImportRecordRef => x !== null),
            sameAsLine: r.sameAsLine,
            decided: r.decidedAt !== null,
        }));
        return { items, nextCursor: rows.length > take ? page[page.length - 1].lineNumber : null };
    });
}

export type CrmImportDecision =
    | { decision: 'CREATE' }
    | { decision: 'MERGE'; targetId: string }
    | { decision: 'SAME_AS_LINE'; lineNumber: number }
    | { decision: 'SKIP' };

/**
 * A person's identity decision on a row that waits, or a change to one not
 * yet committed. MERGE names a suggested record the caller can see;
 * SAME_AS_LINE names an earlier row of the file, whose record this row
 * becomes when that row is committed. The same decision twice is one.
 */
export async function decideCrmImportRow(
    ctx: RequestContext,
    batchId: string,
    rowId: string,
    input: CrmImportDecision,
): Promise<CrmImportRowView> {
    await assertCrm(ctx, 'import', 'CrmImportRow', rowId);
    const decision = input?.decision;
    if (!['CREATE', 'MERGE', 'SAME_AS_LINE', 'SKIP'].includes(decision)) {
        throw badRequest('That is not a decision.', { reason: 'CRM_IMPORT_DECISION_INVALID' });
    }
    await runInTenantContext(ctx, async (db) => {
        await lockBatch(db, ctx, batchId);
        const batch = await readBatch(db, ctx, batchId);
        refuseState(batch, ['READY', 'COMMITTING', 'PAUSED']);
        const row = await db.crmImportRow.findFirst({
            where: { id: rowId, batchId, tenantId: ctx.tenantId },
            select: { id: true, status: true, rowKey: true, suggestedIds: true, lineNumber: true, linkAccountId: true },
        });
        if (!row) throw notFound('Row not found.', { reason: 'CRM_IMPORT_ROW_NOT_FOUND' });
        if (!['NEEDS_REVIEW', 'READY', 'SKIPPED'].includes(row.status) || !row.rowKey) {
            throw new ConflictError('That row cannot be decided.', { reason: 'CRM_IMPORT_ROW_NOT_DECIDABLE', status: row.status });
        }
        const people = batch.kind === 'PEOPLE';
        let data: Prisma.CrmImportRowUpdateManyMutationInput;
        if (input.decision === 'CREATE') {
            data = { status: 'READY', plan: 'CREATE', matchBasis: 'DECIDED', targetAccountId: null, targetPersonId: null, sameAsLine: null };
        } else if (input.decision === 'SKIP') {
            data = { status: 'SKIPPED', plan: null };
        } else if (input.decision === 'MERGE') {
            if (typeof input.targetId !== 'string' || !row.suggestedIds.includes(input.targetId)) {
                throw badRequest('Choose one of the suggested records.', { reason: 'CRM_IMPORT_TARGET_NOT_SUGGESTED' });
            }
            const visible = people
                ? await db.crmPerson.findFirst({
                      where: { id: input.targetId, tenantId: ctx.tenantId, ...visiblePersonWhere(ctx) },
                      select: { id: true },
                  })
                : await db.crmAccount.findFirst({
                      where: { id: input.targetId, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
                      select: { id: true },
                  });
            if (!visible) throw badRequest('Choose one of the suggested records.', { reason: 'CRM_IMPORT_TARGET_NOT_SUGGESTED' });
            data = {
                status: 'READY',
                plan: 'MATCH',
                matchBasis: 'DECIDED',
                targetAccountId: people ? null : visible.id,
                targetPersonId: people ? visible.id : null,
                sameAsLine: null,
            };
        } else {
            const line = input.lineNumber;
            if (typeof line !== 'number' || !Number.isInteger(line) || line >= row.lineNumber) {
                throw badRequest('Name an earlier row of the file.', { reason: 'CRM_IMPORT_SAME_AS_LINE_INVALID' });
            }
            const other = await db.crmImportRow.findFirst({
                where: { tenantId: ctx.tenantId, batchId, lineNumber: line },
                select: { status: true },
            });
            if (!other || !['READY', 'NEEDS_REVIEW', 'COMMITTED'].includes(other.status)) {
                throw badRequest('Name an earlier row of the file that will be imported.', { reason: 'CRM_IMPORT_SAME_AS_LINE_INVALID' });
            }
            data = { status: 'READY', plan: 'CREATE', matchBasis: 'SAME_AS_LINE', targetAccountId: null, targetPersonId: null, sameAsLine: line };
        }
        const changed = await db.crmImportRow.updateMany({
            where: { id: rowId, batchId, tenantId: ctx.tenantId, status: { in: ['NEEDS_REVIEW', 'READY', 'SKIPPED'] } },
            data: { ...data, decidedByUserId: ctx.userId, decidedAt: new Date() },
        });
        if (changed.count !== 1) {
            throw new ConflictError('That row changed meanwhile.', { reason: 'CRM_IMPORT_ROW_NOT_DECIDABLE' });
        }
        await logEvent(db, ctx, {
            action: 'CRM_IMPORT_ROW_DECIDED',
            entityType: 'CrmImportRow',
            entityId: rowId,
            details: 'Import row decided',
            detailsJson: {
                category: 'custom',
                event: 'crm_import_row_decided',
                batchId,
                lineNumber: row.lineNumber,
                decision: input.decision,
                ...(input.decision === 'MERGE' ? { targetId: input.targetId } : {}),
                ...(input.decision === 'SAME_AS_LINE' ? { sameAsLine: input.lineNumber } : {}),
            },
        });
    });
    return readOneRow(ctx, batchId, rowId);
}

async function readOneRow(ctx: RequestContext, batchId: string, rowId: string): Promise<CrmImportRowView> {
    const line = await runInTenantContext(ctx, async (db) => {
        const r = await db.crmImportRow.findFirst({
            where: { id: rowId, batchId, tenantId: ctx.tenantId },
            select: { lineNumber: true },
        });
        if (!r) throw notFound('Row not found.', { reason: 'CRM_IMPORT_ROW_NOT_FOUND' });
        return r.lineNumber;
    });
    const page = await listCrmImportRows(ctx, batchId, { cursor: line - 1, limit: 1 });
    return page.items[0];
}

/** Pause an import: no commit runs until it is resumed. */
export async function pauseCrmImport(ctx: RequestContext, batchId: string, input: { expectedVersion: number }): Promise<CrmImportView> {
    await assertCrm(ctx, 'import', 'CrmImportBatch', batchId);
    return runInTenantContext(ctx, async (db) => {
        await lockBatch(db, ctx, batchId);
        const batch = await readBatch(db, ctx, batchId);
        if (batch.status === 'PAUSED' && batch.reversedByUserId === null) return viewOf(db, ctx, batch);
        if (batch.version !== input.expectedVersion) throw staleVersion('CrmImportBatch', batch.version);
        refuseState(batch, ['READY', 'COMMITTING']);
        const updated = await db.crmImportBatch.update({
            where: { id: batchId },
            data: { status: 'PAUSED', pausedAt: new Date(), version: { increment: 1 } },
            select: batchSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_IMPORT_PAUSED',
            entityType: 'CrmImportBatch',
            entityId: batchId,
            details: 'Import paused',
            detailsJson: { category: 'custom', event: 'crm_import_paused', from: batch.status },
        });
        return viewOf(db, ctx, updated);
    });
}

/** Resume a paused import. A reversal that has begun cannot be resumed from. */
export async function resumeCrmImport(ctx: RequestContext, batchId: string, input: { expectedVersion: number }): Promise<CrmImportView> {
    await assertCrm(ctx, 'import', 'CrmImportBatch', batchId);
    return runInTenantContext(ctx, async (db) => {
        await lockBatch(db, ctx, batchId);
        const batch = await readBatch(db, ctx, batchId);
        if (batch.version !== input.expectedVersion) throw staleVersion('CrmImportBatch', batch.version);
        refuseState(batch, ['PAUSED']);
        const started = await db.crmImportRow.count({ where: { tenantId: ctx.tenantId, batchId, status: 'COMMITTED' } });
        const updated = await db.crmImportBatch.update({
            where: { id: batchId },
            data: { status: started > 0 ? 'COMMITTING' : 'READY', pausedAt: null, version: { increment: 1 } },
            select: batchSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_IMPORT_RESUMED',
            entityType: 'CrmImportBatch',
            entityId: batchId,
            details: 'Import resumed',
            detailsJson: { category: 'custom', event: 'crm_import_resumed', to: updated.status },
        });
        return viewOf(db, ctx, updated);
    });
}

/**
 * The rejected rows as a CSV: the file's own columns and a reason code, so a
 * person can fix them and import them again. Every cell is neutralised
 * against spreadsheet formulas (`toCsv`), and a Bulgarian export carries a
 * byte-order mark.
 */
export async function exportCrmImportRejects(
    ctx: RequestContext,
    batchId: string,
    input: { locale: string },
): Promise<{ filename: string; csv: string; rows: number }> {
    await assertCrm(ctx, 'import', 'CrmImportBatch', batchId);
    return runInTenantContext(ctx, async (db) => {
        const batch = await readBatch(db, ctx, batchId);
        const rows = await db.crmImportRow.findMany({
            where: { tenantId: ctx.tenantId, batchId, status: 'REJECTED' },
            orderBy: { lineNumber: 'asc' },
            select: { lineNumber: true, stagedCells: true, rejectReason: true },
            take: batch.rowCount,
        });
        const headers = headersOf(batch);
        const table: string[][] = [
            ['line', ...headers, 'reject_reason'],
            ...rows.map((r) => {
                const cells = cellsOf(r.stagedCells);
                return [String(r.lineNumber), ...headers.map((_, i) => cells[i] ?? ''), r.rejectReason ?? ''];
            }),
        ];
        await logEvent(db, ctx, {
            action: 'CRM_IMPORT_REJECTS_EXPORTED',
            entityType: 'CrmImportBatch',
            entityId: batchId,
            details: 'Import rejects exported',
            detailsJson: { category: 'custom', event: 'crm_import_rejects_exported', rows: rows.length },
        });
        return {
            filename: `import-${batch.sourceCode}-rejects.csv`,
            csv: csvForLocale(toCsv(table), input.locale),
            rows: rows.length,
        };
    });
}
