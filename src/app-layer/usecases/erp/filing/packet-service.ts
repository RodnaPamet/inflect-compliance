/**
 * What a filing service supplies to the packet engine (Inflect Business P19).
 *
 * The engine (`packets.ts`) owns who may do what, the revisions, the hashes
 * and the refusals every packet shares. A service owns only its data: what a
 * period's packet is built from, how it is built in bounded steps, and what
 * its own rules refuse at a handoff.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { ErpAmendmentBasis, ErpDatasetKind, ErpPacketPartKind, ErpPacketService, FilingFinding } from '@/lib/erp/filing/contract';

export interface FilingBook {
    readonly id: string;
    readonly code: string;
    readonly entityLabel: string;
    readonly taxpayerId: string;
    readonly vatNumber: string | null;
}

/** The packet a build step or a hash reading is for. */
export interface FilingPacketRef {
    readonly id: string;
    readonly bookId: string;
    readonly datasetKind: ErpDatasetKind;
    readonly periodLabel: string;
    readonly revision: number;
    readonly amendmentBasis: string | null;
}

/** One file, or one piece of a file too large to write at once. Pieces of a kind join in `partNo` order. */
export interface FilingPart {
    readonly partKind: ErpPacketPartKind;
    readonly partNo: number;
    readonly bytes: Uint8Array;
    readonly recordCount: number;
}

export type FilingStep =
    | { readonly done: false; readonly state: unknown; readonly parts: readonly FilingPart[] }
    | {
        readonly done: true;
        readonly parts: readonly FilingPart[];
        /** The figures the packet states, as plain JSON: money as minor-unit text. */
        readonly content: unknown;
        readonly findings: readonly FilingFinding[];
        /** Everybody whose own statements the packet repeats. None of them approves it alone. */
        readonly contributorUserIds: readonly string[];
    };

export interface FilingRefusal {
    readonly reason: string;
    readonly message: string;
}

export interface FilingPacketService {
    readonly service: ErpPacketService;
    /** The dated rules of a period and their hash, or null when none cover it. Pure. */
    rulesOf(periodLabel: string): { readonly version: string; readonly hash: string } | null;
    /**
     * What a period's packet is built from, hashed. Two readings with nothing
     * changed between them give one hash. Throws a `ConflictError` with its
     * own reason when the period cannot be prepared (a month not locked, a
     * missing source).
     */
    readSourceHash(db: PrismaTx, ctx: RequestContext, book: FilingBook, periodLabel: string): Promise<string>;
    /**
     * Build one bounded step inside the caller's transaction (well under its
     * five-second limit). `state` is null on the first step and what the last
     * step returned after that. The same sources give the same bytes.
     */
    buildStep(db: PrismaTx, ctx: RequestContext, book: FilingBook, packet: FilingPacketRef, state: unknown): Promise<FilingStep>;
    /** How an accepted filing of this period is corrected on this day, or why it no longer is. `corrections` counts the statutory corrections already accepted. */
    correctionBasis(periodLabel: string, today: string, corrections: number): ErpAmendmentBasis | FilingRefusal;
    /** Why an approved packet may not be handed off yet, or null. */
    handoffRefusal(periodLabel: string): FilingRefusal | null;
    /** The file's own name and type for one kind of part. */
    fileOf(book: FilingBook, periodLabel: string, partKind: ErpPacketPartKind): { readonly fileName: string; readonly contentType: string };
}
