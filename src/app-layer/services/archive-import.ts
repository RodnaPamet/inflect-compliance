/**
 * Unpack a stored ZIP of any size into records, one entry at a time.
 *
 *   turn ──► the starter, read again ──► the archive's directory ──► what may
 *   be taken, and whether it fits ──► per entry: stream it to the store, hash
 *   it on the way, record it ──► DONE | FAILED, and the archive is removed
 *
 * Nothing is unpacked before the whole directory was judged, and no more of the
 * archive is in memory than one chunk. What a kind of import adds, its permission,
 * the types it takes and the record an entry becomes, is `archive-import-rules`.
 *
 * The job may stop anywhere and be run again. An entry's object is named on the
 * import's row before its first byte, and its record, the row's cursor and its
 * counts commit together under the row's lock, so a run that died, or ran
 * twice, neither loses a file nor adds one twice, and leaves no nameless bytes.
 *
 * One archive is unpacked at a time in the whole deployment, and a long one
 * steps back for another every few minutes. A refusal that will not change ends
 * the import with its reason; anything else is thrown, and the queue tries again.
 *
 * @module app-layer/services/archive-import
 */
import type { ArchiveImport } from '@prisma/client';
import { admitEntry, isMetadataEntry } from '@/lib/archive/entry-rules';
import { openZipEntry, readZipDirectory, ZipEntryDamagedError, ZipError, ZipSizeClaimError, type RangedBytes, type ZipEntry, type ZipProblem } from '@/lib/archive/zip-reader';
import { runInTenantContext, withTenantDb } from '@/lib/db-context';
import { AppError } from '@/lib/errors/types';
import { failureCode } from '@/lib/errors/failure-code';
import { logger } from '@/lib/observability/logger';
import { prisma } from '@/lib/prisma';
import { buildTenantObjectKey, getStorageProvider } from '@/lib/storage';
import { ENTRY_ERRORS, type ArchiveImportFailure, type ArchiveImportKind, type EntryLeftOut } from '@/lib/upload/archive-import';
import { resolveInitiatorContext, resolveKeyInitiatorContext } from '../context-system';
import type { RequestContext } from '../types';
import { refuseIfHashKnownInfected } from '../usecases/evidence';
import { importFailureOf, importRefusal } from './archive-import-failure';
import { dropUnpackedObject, endImport } from './archive-import-end';
import { readReport, type ArchiveImportRules, type ReportedEntry } from './archive-import-kind';
import { ARCHIVE_IMPORT_RULES } from './archive-import-rules';
import { storeNamed } from './stored-upload-store';
import { hasRoomForPart, hasRoomForUpload } from './upload-disk-room';
import { takeTurn, type WorkPool } from './work-turn';

export interface ArchiveImportRun {
    /** NOT_RUNNING: there was nothing to do, or another run has it. */
    outcome: 'DONE' | 'FAILED' | 'NOT_RUNNING' | 'WAITING';
    failureCode?: ArchiveImportFailure;
    /** WAITING only: when to ask again. */
    waitMs?: number;
    entries: number;
    imported: number;
    leftOut: number;
}

/** Everything the archive would take when unpacked. Bounds the time one import can hold; the disk has its own rule. */
export const MAX_UNPACKED_BYTES = 1024 ** 4;
/** Folders and macOS metadata an archive may list for each file it may hold. */
const LISTED_PER_FILE = 4;
/** How long a run works before it steps back for another archive. */
const WORK_MS = 5 * 60_000;
const STEP_BACK_MS = 45_000;
/** The starter's authority is read again when it was last read this long ago. */
const AUTHORITY_AGE_MS = 60_000;
/** Faults at one place before it is given up: some three rounds of the queue's own tries, over an hour. */
const MAX_FAULTS = 24;
/** Entries left out are written down this many at a time. */
const SETTLED_AT_ONCE = 200;
/** A path no longer than this is reported whole. */
const REPORTED_PATH_CHARS = 500;

const ERRORS: ReadonlySet<string> = new Set(ENTRY_ERRORS);
const ZIP_FAILURES: Readonly<Record<ZipProblem, ArchiveImportFailure>> = {
    UNREADABLE: 'ARCHIVE_UNREADABLE', TOO_MANY_ENTRIES: 'TOO_MANY_FILES', ENTRIES_OVERLAP: 'ARCHIVE_UNSAFE',
};

/** Another run took the import over. It carries on; this one stops where it is. */
class TakenOver extends Error {}

export async function runArchiveImport({ tenantId, importId }: { tenantId: string; importId: string }, { workMs = WORK_MS } = {}): Promise<ArchiveImportRun> {
    const pool = importPool({ id: importId, tenantId });
    const turn = await takeTurn(pool);
    if (!turn) return { outcome: 'NOT_RUNNING', entries: 0, imported: 0, leftOut: 0 };
    if ('waitMs' in turn) return { outcome: 'WAITING', waitMs: turn.waitMs, entries: 0, imported: 0, leftOut: 0 };
    try {
        return await new Import(tenantId, importId, pool, Date.now() + workMs).run();
    } finally {
        await turn.release();
    }
}

/** One archive at a time in the whole deployment. */
function importPool({ id, tenantId }: { id: string; tenantId: string }): WorkPool {
    const mine = { id, tenantId, status: { in: ['WAITING', 'RUNNING'] } };
    return {
        name: 'archive-import',
        mayStart: async (db, now) => (await db.archiveImport.count({ where: { status: 'RUNNING', workingUntil: { gt: now } } })) === 0,
        waiting: (db, now) => db.archiveImport.count({
            where: { id: { not: id }, status: { in: ['WAITING', 'RUNNING'] }, OR: [{ workingUntil: null }, { workingUntil: { lte: now } }] },
        }),
        start: async (db, until) => (await db.archiveImport.updateMany({ where: mine, data: { status: 'RUNNING', workingUntil: until } })).count > 0,
        move: async (from, to) => (await prisma.archiveImport.updateMany({ where: { ...mine, workingUntil: from }, data: { workingUntil: to } })).count > 0,
    };
}

type Planned = { entry: ZipEntry; name: string; mimeType: string } | { entry: ZipEntry; leftOut: EntryLeftOut };

/** What is settled so far: the row's own numbers, and what is not yet written to it. */
interface Settled {
    nextEntry: number;
    importedCount: number;
    skippedCount: number;
    erroredCount: number;
    report: ReportedEntry[];
}

class Import {
    private row!: ArchiveImport;
    private rules!: ArchiveImportRules;
    private settled!: Settled;
    /** The cursor as the row has it. */
    private saved = 0;
    private authority: { ctx: RequestContext; at: number } | null = null;

    constructor(
        private readonly tenantId: string,
        private readonly importId: string,
        private readonly pool: WorkPool,
        private readonly workUntil: number,
    ) {}

    async run(): Promise<ArchiveImportRun> {
        this.row = await withTenantDb(this.tenantId, (db) => db.archiveImport.findFirstOrThrow({ where: { id: this.importId, tenantId: this.tenantId } }));
        this.rules = ARCHIVE_IMPORT_RULES[this.row.importKind as ArchiveImportKind];
        this.saved = this.row.nextEntry;
        const { nextEntry, importedCount, skippedCount, erroredCount } = this.row;
        this.settled = { nextEntry, importedCount, skippedCount, erroredCount, report: readReport(this.row.reportJson) };
        try {
            return await this.unpack();
        } catch (err) {
            if (err instanceof TakenOver) return this.result('NOT_RUNNING');
            const failure = importFailureOf(err);
            if (failure) return this.end(failure);
            await this.countFault(err);
            throw err;
        }
    }

    private async unpack(): Promise<ArchiveImportRun> {
        const ctx = await this.starter();
        // What a run that died left behind: an object half written, and what follows the last record.
        if (this.row.entryPathKey && !(await dropUnpackedObject(this.row))) throw new Error('archive-import: an unpacked object could not be removed');
        if (this.row.lastRecordId) await this.rules.after(ctx, this.row, this.row.lastRecordId);

        const { source, plan } = await this.open();
        const givenUp = this.row.faults >= MAX_FAULTS ? this.row.nextEntry : -1;
        while (this.settled.nextEntry < plan.length) {
            const i = this.settled.nextEntry;
            const item = plan[i];
            if ('leftOut' in item || i === givenUp) {
                this.settle(item.entry.path, 'leftOut' in item ? item.leftOut : 'not-saved');
                if (this.settled.nextEntry - this.saved >= SETTLED_AT_ONCE) await this.save();
                continue;
            }
            if (Date.now() > this.workUntil && (await this.pool.waiting(prisma, new Date())) > 0) {
                await this.save();
                return { ...this.result('WAITING'), waitMs: STEP_BACK_MS };
            }
            await this.take(source, item);
        }
        return this.end(null);
    }

    /** The starter as they stand now, with what the import needs asked again. */
    private async starter(): Promise<RequestContext> {
        if (!this.authority || Date.now() - this.authority.at > AUTHORITY_AGE_MS) {
            const ctx = await starterContext(this.row);
            if (!ctx) throw importRefusal('STARTER_LEFT');
            await this.rules.authorize(ctx, this.row);
            this.authority = { ctx, at: Date.now() };
        }
        return this.authority.ctx;
    }

    /** Read the directory and judge every entry, before anything is unpacked. */
    private async open(): Promise<{ source: RangedBytes; plan: Planned[] }> {
        const archive = await this.rules.archiveOf(this.row);
        // Faults before the first entry could be reached again: the archive itself does not open.
        if (!archive || (this.row.entryCount === null && this.row.faults >= MAX_FAULTS)) throw importRefusal('IMPORT_FAILED');
        const holding = storeNamed(archive.storageProvider);
        const source: RangedBytes = { sizeBytes: archive.sizeBytes, read: (start, end) => holding.readStream(archive.pathKey, { start, end }) };

        let listed: ZipEntry[];
        try {
            listed = await readZipDirectory(source, { maxEntries: this.rules.maxFiles * LISTED_PER_FILE });
        } catch (err) {
            throw err instanceof ZipError ? importRefusal(ZIP_FAILURES[err.problem]) : err;
        }
        const files = listed.filter((entry) => entry.kind !== 'folder' && !isMetadataEntry(entry.path));
        if (files.length === 0) throw importRefusal('ARCHIVE_EMPTY');
        if (files.length > this.rules.maxFiles) throw importRefusal('TOO_MANY_FILES');

        // Two entries with one path: the last one is the file, as every tool that unpacks has it.
        const last = new Map(files.map((entry, i) => [entry.path, i]));
        const plan = files.map((entry, i) => this.judge(entry, last.get(entry.path) !== i));

        const bytes = plan.reduce((sum, item) => sum + ('leftOut' in item ? 0 : item.entry.sizeBytes), 0);
        if (bytes > MAX_UNPACKED_BYTES) throw importRefusal('TOO_LARGE_UNPACKED');
        if (this.row.entryCount === null) {
            if (!(await hasRoomForUpload(getStorageProvider(), this.row.startedByUserId ?? '', bytes))) throw importRefusal('NO_SPACE');
            await this.update({ entryCount: plan.length });
        }
        return { source, plan };
    }

    private judge(entry: ZipEntry, repeated: boolean): Planned {
        const admitted = admitEntry(entry);
        if ('refused' in admitted) return { entry, leftOut: admitted.refused };
        const type = this.rules.typeOf(admitted.name);
        if ('refused' in type) return { entry, leftOut: type.refused };
        if (entry.sizeBytes === 0) return { entry, leftOut: 'empty' };
        if (repeated) return { entry, leftOut: 'duplicate-name' };
        return { entry, name: admitted.name, mimeType: type.mimeType };
    }

    /** Unpack one entry to the store and record it. */
    private async take(source: RangedBytes, { entry, name, mimeType }: Extract<Planned, { name: string }>): Promise<void> {
        const store = getStorageProvider();
        if (!(await hasRoomForPart(store, entry.sizeBytes))) throw importRefusal('NO_SPACE');
        const pathKey = buildTenantObjectKey(this.tenantId, 'evidence', name);
        await this.save({ entryPathKey: pathKey, entryStorage: store.name });
        try {
            const written = await store.write(pathKey, openZipEntry(source, entry), { mimeType, maxSizeBytes: entry.sizeBytes });
            // A long entry takes minutes, in which the permission may have gone.
            const ctx = await this.starter();
            await refuseIfHashKnownInfected(ctx, store, written, { pathKey, originalName: name, via: 're-upload' }, { keepBytes: true });
            await this.record(ctx, entry, { pathKey, originalName: name, mimeType, storageProvider: store.name, ...written });
        } catch (err) {
            if (err instanceof TakenOver) {
                // The run that took over removed what it saw, which this one has just written again.
                await store.delete(pathKey);
                throw err;
            }
            const leftOut = err instanceof ZipEntryDamagedError || err instanceof ZipSizeClaimError ? 'damaged'
                : err instanceof AppError && err.message === 'FILE_INFECTED' ? 'infected' : null;
            if (!leftOut) throw err;
            this.settle(entry.path, leftOut);
            await this.dropUnpacked(pathKey, store.name);
            // One false size, and every check made before unpacking read false sizes.
            if (err instanceof ZipSizeClaimError) throw importRefusal('ARCHIVE_UNSAFE');
        }
    }

    /** The record, the cursor and the counts, in one commit; only while this run still has the entry. */
    private async record(ctx: RequestContext, entry: ZipEntry, stored: Parameters<ArchiveImportRules['record']>[3]): Promise<void> {
        const before = this.settled;
        const recorded = await runInTenantContext(ctx, async (db) => {
            const [locked] = await db.$queryRaw<Array<{ status: string; nextEntry: number; entryPathKey: string | null }>>`
                SELECT "status", "nextEntry", "entryPathKey" FROM "ArchiveImport" WHERE "id" = ${this.importId} AND "tenantId" = ${this.tenantId} FOR UPDATE`;
            if (locked?.status !== 'RUNNING' || locked.nextEntry !== before.nextEntry || locked.entryPathKey !== stored.pathKey) throw new TakenOver();
            const result = await this.rules.record(db, ctx, this.row, stored, entry.path);
            const kept = result.recordId !== undefined && !result.bytesRedundant;
            const after = next(before, this.rules, entry.path, result.leftOut ?? (result.recordId ? null : 'already-there'));
            await db.archiveImport.update({
                where: { id: this.importId, tenantId: this.tenantId },
                data: {
                    ...columns(after), faults: 0, ...(result.recordId && { lastRecordId: result.recordId }),
                    // The record's own file now.
                    ...(kept && { entryPathKey: null, entryStorage: null }),
                },
            });
            return { ...result, kept, after };
        });
        this.settled = recorded.after;
        this.saved = recorded.after.nextEntry;
        if (!recorded.kept) await this.dropUnpacked(stored.pathKey, stored.storageProvider);
        if (recorded.recordId) await this.rules.after(ctx, this.row, recorded.recordId);
    }

    /** Settle the next entry as left out, in memory; `save` writes it down. */
    private settle(path: string, leftOut: EntryLeftOut): void {
        this.settled = next(this.settled, this.rules, path, leftOut);
    }

    /** Write down what is settled, if the row is still where this run left it. */
    private async save(also: { entryPathKey?: string | null; entryStorage?: string | null } = {}): Promise<void> {
        const moved = this.settled.nextEntry > this.saved;
        if (!moved && Object.keys(also).length === 0) return;
        await this.update({ ...(moved && { ...columns(this.settled), faults: 0 }), ...also });
        this.saved = this.settled.nextEntry;
    }

    private async update(data: Partial<Pick<ArchiveImport, 'entryCount' | 'entryPathKey' | 'entryStorage' | 'faults' | 'nextEntry'>>): Promise<void> {
        const { count } = await withTenantDb(this.tenantId, (db) => db.archiveImport.updateMany({
            where: {
                id: this.importId, tenantId: this.tenantId, status: 'RUNNING', nextEntry: this.saved,
                // A second object is never named while one waits to be removed.
                ...(data.entryPathKey && { entryPathKey: null }),
            },
            data,
        }));
        if (count === 0) throw new TakenOver();
    }

    private async dropUnpacked(entryPathKey: string, entryStorage: string): Promise<void> {
        if (!(await dropUnpackedObject({ ...this.row, entryPathKey, entryStorage }))) throw new Error('archive-import: an unpacked object could not be removed');
    }

    private async end(failure: ArchiveImportFailure | null): Promise<ArchiveImportRun> {
        await this.save();
        const ended = await endImport({ id: this.importId, tenantId: this.tenantId }, failure);
        if (!ended) return this.result('NOT_RUNNING');
        logger.info('A ZIP import ended', {
            component: 'archive-import', importId: this.importId, importKind: this.row.importKind, ...(failure && { code: failure }),
            entries: this.settled.nextEntry, imported: this.settled.importedCount,
        });
        return { ...this.result(failure ? 'FAILED' : 'DONE'), ...(failure && { failureCode: failure }) };
    }

    private async countFault(err: unknown): Promise<void> {
        logger.warn('A ZIP import met a fault; the queue tries again', {
            component: 'archive-import', importId: this.importId, entry: this.settled.nextEntry, code: failureCode(err),
        });
        try {
            await withTenantDb(this.tenantId, (db) => db.archiveImport.updateMany({
                where: { id: this.importId, tenantId: this.tenantId, status: 'RUNNING' }, data: { faults: { increment: 1 } },
            }));
        } catch { /* the database is what is away: the queue's own tries count */ }
    }

    private result(outcome: ArchiveImportRun['outcome']): ArchiveImportRun {
        const { nextEntry, importedCount, skippedCount, erroredCount } = this.settled;
        return { outcome, entries: nextEntry, imported: importedCount, leftOut: skippedCount + erroredCount };
    }
}

/** What is settled once the next entry is: taken in, already there, or left out for a reason. */
function next(from: Settled, rules: ArchiveImportRules, path: string, became: EntryLeftOut | 'already-there' | null): Settled {
    const outcome = became === null ? 'IMPORTED' : became === 'already-there' ? 'DUPLICATE' : 'LEFT_OUT';
    const reported = (rules.reports === 'ALL' || outcome !== 'IMPORTED') && from.report.length < rules.maxReported;
    return {
        nextEntry: from.nextEntry + 1,
        importedCount: from.importedCount + (outcome === 'IMPORTED' ? 1 : 0),
        skippedCount: from.skippedCount + (outcome !== 'IMPORTED' && !ERRORS.has(became!) ? 1 : 0),
        erroredCount: from.erroredCount + (became !== null && ERRORS.has(became) ? 1 : 0),
        report: reported
            ? [...from.report, { path: path.slice(0, REPORTED_PATH_CHARS), outcome, ...(outcome === 'LEFT_OUT' && { reason: became as EntryLeftOut }) }]
            : from.report,
    };
}

function columns({ report, ...counts }: Settled) {
    return { ...counts, reportJson: report.length > 0 ? JSON.stringify(report) : null };
}

/** The person, or the key and its person, the import acts for; `null` once either may not. */
async function starterContext({ id, tenantId, startedByUserId, apiKeyId }: ArchiveImport): Promise<RequestContext | null> {
    if (!startedByUserId) return null;
    const asked = { tenantId, userId: startedByUserId, requestId: `archive-import-${id}` };
    if (!apiKeyId) return resolveInitiatorContext(asked);
    const resolved = await resolveKeyInitiatorContext({ ...asked, apiKeyId });
    return resolved.ok ? resolved.ctx : null;
}
