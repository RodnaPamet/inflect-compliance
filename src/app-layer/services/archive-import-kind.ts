/**
 * What a kind of ZIP import says of itself, and what an import reports of its
 * entries. The kinds are in `archive-import-rules`.
 *
 * @module app-layer/services/archive-import-kind
 */
import type { ArchiveImport, Prisma } from '@prisma/client';
import { extensionOf } from '@/lib/archive/entry-rules';
import type { PrismaTx } from '@/lib/db-context';
import { isAllowedMime } from '@/lib/storage';
import type { ArchiveImportFailure, EntryLeftOut } from '@/lib/upload/archive-import';
import type { RequestContext } from '../types';
import type { StoredBytes } from './written-file';

export interface StoredArchive {
    readonly pathKey: string;
    readonly storageProvider: string;
    readonly sizeBytes: number;
}

/** What an entry became: a record of its own, nothing new when neither is set, or nothing at all. */
export interface EntryRecorded {
    readonly recordId?: string;
    readonly leftOut?: EntryLeftOut;
    /** An older record already holds the same bytes, so the copy just unpacked is not needed. */
    readonly bytesRedundant: boolean;
}

/** Archives past either of these take turns at one place, so none of them holds back a small one. */
const SMALL_ARCHIVE_BYTES = 25 * 1024 ** 2;
const SMALL_UNPACKED_BYTES = 500 * 1024 ** 2;

export function isLargeArchive(size: { packedBytes: number } | { unpackedBytes: number }): boolean {
    return 'packedBytes' in size ? size.packedBytes > SMALL_ARCHIVE_BYTES : size.unpackedBytes > SMALL_UNPACKED_BYTES;
}

export interface ArchiveImportRules {
    /** More files than this, and nothing is unpacked. */
    readonly maxFiles: number;
    /** Which entries the import's report lists, and at most how many. */
    readonly reports: 'ALL' | 'LEFT_OUT';
    readonly maxReported: number;
    /** The archive's stored file, or `null` when it may not be read any more. */
    archiveOf(row: ArchiveImport): Promise<StoredArchive | null>;
    /** The permission and the target. Asked when the job starts and again as it goes. */
    authorize(ctx: RequestContext, row: ArchiveImport): Promise<void>;
    /** What a file of this name is stored as, or why it is not taken. */
    typeOf(name: string): { mimeType: string } | { refused: EntryLeftOut };
    record(db: PrismaTx, ctx: RequestContext, row: ArchiveImport, stored: StoredBytes, path: string): Promise<EntryRecorded>;
    /** What follows the commit of a record. Safe to repeat. */
    after(ctx: RequestContext, row: ArchiveImport, recordId: string): Promise<void>;
    /** What else is written when the import ends, in the same transaction. */
    ended(db: PrismaTx, row: EndingImport, failure: ArchiveImportFailure | null): Promise<void>;
}

/** What ending an import reads of its row. Nothing encrypted, so an import whose key is gone ends too. */
export const ENDING_IMPORT_SELECT = {
    id: true, tenantId: true, importKind: true, targetId: true, archiveFileRecordId: true, reportJson: true, createdAt: true,
} as const satisfies Prisma.ArchiveImportSelect;
export type EndingImport = Prisma.ArchiveImportGetPayload<{ select: typeof ENDING_IMPORT_SELECT }>;

/** The type an extension stands for, when the deployment takes that type. */
export function typeByExtension(types: Readonly<Record<string, string>>, name: string): { mimeType: string } | { refused: EntryLeftOut } {
    const extension = extensionOf(name);
    const mimeType = Object.hasOwn(types, extension) ? types[extension] : undefined;
    return mimeType && isAllowedMime(mimeType) ? { mimeType } : { refused: 'extension-not-allowed' };
}

/** What became of one entry, as the import's row lists it. */
export interface ReportedEntry {
    readonly path: string;
    readonly outcome: 'IMPORTED' | 'DUPLICATE' | 'LEFT_OUT';
    readonly reason?: EntryLeftOut;
}

export function readReport(json: string | null): ReportedEntry[] {
    return json ? (JSON.parse(json) as ReportedEntry[]) : [];
}
