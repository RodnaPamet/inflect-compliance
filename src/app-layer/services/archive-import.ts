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
 * Each run writes its own lease on the row first, and only the run whose lease
 * it is writes there: one that lost its turn while it worked records nothing.
 *
 * Two archives are unpacked at a time in the whole deployment, one large one at
 * most, and a long one steps back for another every few minutes. One the disk has
 * no room for waits a day for it. A refusal that will not change ends the import
 * with its reason; anything else is thrown, and the queue tries again.
 *
 * @module app-layer/services/archive-import
 */
import { randomUUID } from 'node:crypto';
import { addAbortSignal } from 'node:stream';
import type { ArchiveImport, Prisma } from '@prisma/client';
import { admitEntry, isLikelyZipBombEntry, isMetadataEntry, MAX_RATIO } from '@/lib/archive/entry-rules';
import {
    openZipEntry, readZipDirectory, WRAP_BYTES, ZipEntryDamagedError, ZipError, ZipSizeClaimError, type RangedBytes, type ZipEntry, type ZipProblem,
} from '@/lib/archive/zip-reader';
import { runInTenantContext, withTenantDb } from '@/lib/db-context';
import { AppError } from '@/lib/errors/types';
import { failureCode } from '@/lib/errors/failure-code';
import { logger } from '@/lib/observability/logger';
import { prisma } from '@/lib/prisma';
import { buildTenantObjectKey, getStorageProvider } from '@/lib/storage';
import { ENTRY_ERRORS, type ArchiveImportFailure, type ArchiveImportKind, type EntryLeftOut } from '@/lib/upload/archive-import';
import { resolveInitiatorContext, resolveKeyInitiatorContext } from '../context-system';
import { workerStopping } from '../jobs/worker-stopping';
import type { RequestContext } from '../types';
import { refuseIfHashKnownInfected } from '../usecases/evidence';
import { importFailureOf, importRefusal } from './archive-import-failure';
import { dropUnpackedObject, endImport } from './archive-import-end';
import { isLargeArchive, readReport, type ArchiveImportRules, type ReportedEntry } from './archive-import-kind';
import { ARCHIVE_IMPORT_RULES } from './archive-import-rules';
import { storeNamed } from './stored-upload-store';
import { couldEverFit, hasRoomForPart, hasRoomForUpload } from './upload-disk-room';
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
/** Imports unpacked at once in the whole deployment. */
const AT_ONCE = 2;
/** How long an import waits for room on the disk, and how often it looks. */
const ROOM_PATIENCE_MS = 24 * 60 * 60_000;
const ROOM_ASKED_MS = 5 * 60_000;
/** After a restart the new worker takes the job up. */
const RESTART_MS = 5_000;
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
/** The disk has no room now for what comes next. It may later. */
class NoRoom extends Error {}
/** Stop here and go on after a while, with nothing gone wrong. */
class StepBack extends Error {
    constructor(readonly waitMs: number) { super('archive-import: steps back'); }
}

export async function runArchiveImport(
    { tenantId, importId }: { tenantId: string; importId: string },
    { workMs = WORK_MS, stop = workerStopping }: { workMs?: number; stop?: AbortSignal } = {},
): Promise<ArchiveImportRun> {
    const nothing = { outcome: 'NOT_RUNNING', entries: 0, imported: 0, leftOut: 0 } as const;
    const row = await withTenantDb(tenantId, (db) => db.archiveImport.findFirst({ where: { id: importId, tenantId }, select: { isLarge: true } }));
    if (!row) return nothing;
    const lease = { id: importId, tenantId, leaseHolder: randomUUID() };
    const pool = importPool(lease, row.isLarge);
    const turn = await takeTurn(pool);
    if (!turn) return nothing;
    if ('waitMs' in turn) return { ...nothing, outcome: 'WAITING', waitMs: turn.waitMs };
    try {
        return await new Import(lease, pool, Date.now() + workMs, stop).run();
    } finally {
        await turn.release();
    }
}

/** One run's hold on an import. */
interface Lease {
    readonly id: string;
    readonly tenantId: string;
    readonly leaseHolder: string;
}

/**
 * Two at a time in the whole deployment, one large one at most: a file of many
 * gigabytes takes hours, and the small archives of everybody go past it.
 */
function importPool({ id, tenantId, leaseHolder }: Lease, isLarge: boolean): WorkPool {
    const open = { in: ['WAITING', 'RUNNING'] };
    return {
        name: 'archive-import',
        mayStart: async (db, now) => {
            const held = await db.archiveImport.findMany({
                where: { status: 'RUNNING', workingUntil: { gt: now } }, orderBy: { id: 'asc' }, take: AT_ONCE, select: { id: true, isLarge: true },
            });
            return held.length < AT_ONCE && held.every((other) => other.id !== id && !(isLarge && other.isLarge));
        },
        // The ones it stands in the way of: not the other size, and not one that waits for room.
        waiting: (db, now) => db.archiveImport.count({
            where: { id: { not: id }, isLarge, status: open, roomShortSince: null, OR: [{ workingUntil: null }, { workingUntil: { lte: now } }] },
        }),
        start: async (db, until) => (await db.archiveImport.updateMany({
            where: { id, tenantId, status: open }, data: { status: 'RUNNING', workingUntil: until, leaseHolder },
        })).count > 0,
        move: async (from, to) => (await prisma.archiveImport.updateMany({
            where: { id, tenantId, leaseHolder, status: 'RUNNING', workingUntil: from }, data: { workingUntil: to },
        })).count > 0,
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
    /** What the whole archive unpacks to, as far as is known. */
    private unpackedBytes = 0;
    private readonly tenantId: string;
    private readonly importId: string;

    constructor(
        private readonly lease: Lease,
        private readonly pool: WorkPool,
        private readonly workUntil: number,
        private readonly stop: AbortSignal,
    ) {
        this.tenantId = lease.tenantId;
        this.importId = lease.id;
    }

    async run(): Promise<ArchiveImportRun> {
        // Read after the lease was written: an earlier run has recorded all it ever will.
        this.row = await withTenantDb(this.tenantId, (db) => db.archiveImport.findFirstOrThrow({ where: { id: this.importId, tenantId: this.tenantId } }));
        this.rules = ARCHIVE_IMPORT_RULES[this.row.importKind as ArchiveImportKind];
        this.saved = this.row.nextEntry;
        const { nextEntry, importedCount, skippedCount, erroredCount } = this.row;
        this.settled = { nextEntry, importedCount, skippedCount, erroredCount, report: readReport(this.row.reportJson) };
        try {
            try {
                return await this.unpack();
            } catch (err) {
                if (err instanceof NoRoom) return await this.waitForRoom();
                const failure = importFailureOf(err);
                if (!failure) throw err;
                return await this.end(failure);
            }
        } catch (err) {
            if (err instanceof TakenOver) return this.result('NOT_RUNNING');
            if (err instanceof StepBack) return { ...this.result('WAITING'), waitMs: err.waitMs };
            if (this.stop.aborted) return { ...this.result('WAITING'), waitMs: RESTART_MS };
            await this.countFault(err);
            throw err;
        }
    }

    /** Go back to the queue until the disk has room, for a day. The archive stays, so nobody sends it twice. */
    private async waitForRoom(): Promise<ArchiveImportRun> {
        const since = this.row.roomShortSince ?? new Date();
        if (Date.now() - since.getTime() > ROOM_PATIENCE_MS) return this.end('NO_SPACE');
        await this.save({ roomShortSince: since });
        throw new StepBack(ROOM_ASKED_MS);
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
            const restarting = this.stop.aborted;
            if (restarting || (Date.now() > this.workUntil && (await this.pool.waiting(prisma, new Date())) > 0)) {
                await this.save();
                throw new StepBack(restarting ? RESTART_MS : STEP_BACK_MS);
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
        this.unpackedBytes = bytes;
        const store = getStorageProvider();
        if (this.row.entryCount === null && !(await couldEverFit(store, bytes))) throw importRefusal('NO_SPACE');
        if (!this.row.isLarge && isLargeArchive({ unpackedBytes: bytes })) {
            // It has a small one's place. It comes back for a large one's.
            await this.update({ isLarge: true });
            throw new StepBack(1000);
        }
        if (this.row.entryCount === null) {
            if (!(await hasRoomForUpload(store, this.row.startedByUserId ?? '', bytes))) throw new NoRoom();
            await this.update({ entryCount: plan.length, roomShortSince: null });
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
        if (!(await hasRoomForPart(store, entry.sizeBytes))) throw new NoRoom();
        const pathKey = buildTenantObjectKey(this.tenantId, 'evidence', name);
        // One that may be larger may still lack room further on, which counts from when it was first short.
        await this.save({ entryPathKey: pathKey, entryStorage: store.name, ...(!entry.mayBeLarger && { roomShortSince: null }) });
        try {
            const written = await store.write(pathKey, addAbortSignal(this.stop, openZipEntry(source, entry, (toBytes) => this.mayGrow(entry, toBytes))), {
                mimeType,
                maxSizeBytes: entry.mayBeLarger ? Math.max(entry.sizeBytes, Math.min(entry.packedBytes * MAX_RATIO, MAX_UNPACKED_BYTES)) : entry.sizeBytes,
            });
            // A long entry takes minutes, in which the permission may have gone.
            const ctx = await this.starter();
            await refuseIfHashKnownInfected(ctx, store, written, { pathKey, originalName: name, via: 're-upload' }, { keepBytes: true });
            await this.record(ctx, entry, { pathKey, originalName: name, mimeType, storageProvider: store.name, ...written });
        } catch (err) {
            const leftOut = err instanceof ZipEntryDamagedError || err instanceof ZipSizeClaimError ? 'damaged'
                : err instanceof AppError && err.message === 'FILE_INFECTED' ? 'infected' : null;
            if (!leftOut) {
                // The next run removes what the row still names. One that was ended, erased or taken over
                // meanwhile had its object removed while this run was still writing it.
                if (await this.stillHeld()) throw err;
                await dropUnpackedObject({ ...this.row, entryPathKey: pathKey, entryStorage: store.name });
                throw new TakenOver();
            }
            this.settle(entry.path, leftOut);
            await this.dropUnpacked(pathKey, store.name);
            // One false size, and every check made before unpacking read false sizes.
            if (err instanceof ZipSizeClaimError) throw importRefusal('ARCHIVE_UNSAFE');
        }
    }

    /**
     * An entry whose size may have lost whole times 4 GiB has passed what it
     * stated. The larger size is held to every rule the stated one was.
     */
    private async mayGrow({ packedBytes }: ZipEntry, toBytes: number): Promise<boolean> {
        if (isLikelyZipBombEntry({ packedBytes, sizeBytes: toBytes })) return false;
        this.unpackedBytes += WRAP_BYTES;
        if (this.unpackedBytes > MAX_UNPACKED_BYTES) throw importRefusal('TOO_LARGE_UNPACKED');
        if (!(await hasRoomForPart(getStorageProvider(), WRAP_BYTES))) throw new NoRoom();
        return true;
    }

    /** Whether the import is still this run's. True when nobody can say: the row then still names the object. */
    private async stillHeld(): Promise<boolean> {
        try {
            return (await withTenantDb(this.tenantId, (db) => db.archiveImport.count({ where: { ...this.lease, status: 'RUNNING' } }))) > 0;
        } catch {
            return true;
        }
    }

    /** The record, the cursor and the counts, in one commit; only while this run still has the entry. */
    private async record(ctx: RequestContext, entry: ZipEntry, stored: Parameters<ArchiveImportRules['record']>[3]): Promise<void> {
        const before = this.settled;
        const recorded = await runInTenantContext(ctx, async (db) => {
            const [locked] = await db.$queryRaw<Array<{ status: string; leaseHolder: string | null }>>`
                SELECT "status", "leaseHolder" FROM "ArchiveImport" WHERE "id" = ${this.importId} AND "tenantId" = ${this.tenantId} FOR UPDATE`;
            if (locked?.status !== 'RUNNING' || locked.leaseHolder !== this.lease.leaseHolder) throw new TakenOver();
            const result = await this.rules.record(db, ctx, this.row, stored, entry.path);
            const kept = result.recordId !== undefined && !result.bytesRedundant;
            const after = next(before, this.rules, entry.path, result.leftOut ?? (result.recordId ? null : 'already-there'));
            await db.archiveImport.update({
                where: { id: this.importId, tenantId: this.tenantId },
                data: {
                    ...columns(after), faults: 0, roomShortSince: null, ...(result.recordId && { lastRecordId: result.recordId }),
                    // The record's own file now.
                    ...(kept && { entryPathKey: null, entryStorage: null }),
                },
            });
            return { ...result, kept, after };
        });
        this.settled = recorded.after;
        this.saved = recorded.after.nextEntry;
        this.row = { ...this.row, roomShortSince: null };
        if (!recorded.kept) await this.dropUnpacked(stored.pathKey, stored.storageProvider);
        if (recorded.recordId) await this.rules.after(ctx, this.row, recorded.recordId);
    }

    /** Settle the next entry as left out, in memory; `save` writes it down. */
    private settle(path: string, leftOut: EntryLeftOut): void {
        this.settled = next(this.settled, this.rules, path, leftOut);
    }

    /** Write down what is settled, if the row is still where this run left it. */
    private async save(also: Pick<Partial<ArchiveImport>, 'entryPathKey' | 'entryStorage' | 'roomShortSince'> = {}): Promise<void> {
        const moved = this.settled.nextEntry > this.saved;
        if (!moved && Object.keys(also).length === 0) return;
        await this.update({ ...(moved && { ...columns(this.settled), faults: 0 }), ...also });
        this.saved = this.settled.nextEntry;
    }

    private async update(data: Prisma.ArchiveImportUpdateManyMutationInput): Promise<void> {
        const { count } = await withTenantDb(this.tenantId, (db) => db.archiveImport.updateMany({
            where: {
                ...this.lease, status: 'RUNNING',
                // A second object is never named while one waits to be removed.
                ...(data.entryPathKey && { entryPathKey: null }),
            },
            data,
        }));
        if (count === 0) throw new TakenOver();
        if (data.roomShortSince !== undefined) this.row = { ...this.row, roomShortSince: data.roomShortSince as Date | null };
    }

    private async dropUnpacked(entryPathKey: string, entryStorage: string): Promise<void> {
        if (!(await dropUnpackedObject({ ...this.row, entryPathKey, entryStorage }))) throw new Error('archive-import: an unpacked object could not be removed');
    }

    private async end(failure: ArchiveImportFailure | null): Promise<ArchiveImportRun> {
        await this.save();
        const ended = await endImport(this.lease, failure);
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
                where: { ...this.lease, status: 'RUNNING' }, data: { faults: { increment: 1 } },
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
