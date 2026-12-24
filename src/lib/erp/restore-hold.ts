/**
 * ERP after a database restore (Inflect Business P27, rule 13): the manifest
 * and the pure rules.
 *
 * A database restored to an earlier moment does not know what left ERP after
 * it: invoices issued, payments sent, returns filed, declarations and register
 * records handed in. Acting on such rows gives a number twice, pays twice or
 * files twice. So the operator who restores a workspace places ERP's hold with
 * a MANIFEST made from sources outside the database: the issued PDFs, the bank
 * files and statements, the portals' own receipts, the logs.
 *
 * `erp-restore-manifest/1`:
 *
 *   books    every book, with the highest document number ever given (0 for
 *            none). No later document may take a number up to it.
 *   effects  one line per thing that left, whether or not the restored
 *            database still knows it. `reference` is the id it had, and
 *            `sourceReference` what asked for it:
 *
 *              kind             reference                  sourceReference
 *              SALES_DOCUMENT   the document               an invoice's source reference
 *                                                          (the CRM request or the order); a
 *                                                          note's invoice, by its number
 *              PAYMENT_BATCH    the batch                  the open item or the obligation it
 *                                                          paid: one line for each
 *              FILING           the attempt or VAT package the filing obligation
 *              DECLARATION      the attempt                the declaration or certificate
 *              REGISTER_RECORD  the submission             the employment event
 *
 * It names ids, numbers, days, amounts in cents and hashes, never a person's or
 * a company's name. Parsing is strict: an unknown member is refused, so a
 * mistyped manifest never passes as an empty one.
 */

export const ERP_RESTORE_MANIFEST_CONTRACT = 'erp-restore-manifest/1';

/** The most effects, and the most books, one manifest names. */
export const ERP_RESTORE_MANIFEST_MAX = 5_000;

export const ERP_LOST_EFFECT_KINDS = ['SALES_DOCUMENT', 'PAYMENT_BATCH', 'FILING', 'DECLARATION', 'REGISTER_RECORD'] as const;
export type ErpLostEffectKind = (typeof ERP_LOST_EFFECT_KINDS)[number];

/** How a lost effect is settled: made again here, shown never to have happened, or dealt with outside ERP. */
export const ERP_LOST_EFFECT_SETTLEMENTS = ['RECORDED_AGAIN', 'CONFIRMED_ABSENT', 'SETTLED_OUTSIDE'] as const;
export type ErpLostEffectSettlement = (typeof ERP_LOST_EFFECT_SETTLEMENTS)[number];

export const ERP_LOST_DOCUMENT_KINDS = ['INVOICE', 'DEBIT_NOTE', 'CREDIT_NOTE'] as const;
export type ErpLostDocumentKind = (typeof ERP_LOST_DOCUMENT_KINDS)[number];
/** The codes a document is voided with, repeated here so this file needs nothing of the server. */
export const ERP_LOST_DOCUMENT_VOIDS = ['ISSUED_IN_ERROR', 'DUPLICATE', 'NOT_DELIVERED'] as const;

/** The most a document number may be: ten digits. */
export const ERP_NUMBER_MAX = 9_999_999_999;

export interface ErpRestoreManifestEffect {
    readonly kind: ErpLostEffectKind;
    readonly bookId: string;
    readonly reference: string;
    readonly sourceReference: string;
    /** The day it happened: a document's issue day. */
    readonly day: string;
    readonly documentNumber?: number;
    readonly documentKind?: ErpLostDocumentKind;
    /** Set when the document was voided after the restore point too. */
    readonly voidCode?: (typeof ERP_LOST_DOCUMENT_VOIDS)[number];
    /** SHA-256 of what the document said, and of its rendering, when known. */
    readonly contentSha256?: string;
    readonly artifactSha256?: string;
    readonly grossMinor?: number;
}

export interface ErpRestoreManifest {
    readonly contract: typeof ERP_RESTORE_MANIFEST_CONTRACT;
    readonly books: readonly { readonly bookId: string; readonly highestNumber: number }[];
    readonly effects: readonly ErpRestoreManifestEffect[];
}

export class ErpRestoreManifestError extends Error {
    constructor(readonly code: string) {
        super(`The restore manifest is not valid (${code}).`);
        this.name = 'ErpRestoreManifestError';
    }
}

/** An id, or a source's own reference such as `INV-7`. Never a sentence, so it names nobody. */
export const ERP_EFFECT_REFERENCE = /^[A-Za-z0-9._:/-]{1,80}$/;
const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;
const HASH = /^[0-9a-f]{64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function isDay(value: unknown): value is string {
    if (typeof value !== 'string' || !DAY.test(value)) return false;
    const at = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

function record(value: unknown, members: readonly string[], code: string): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ErpRestoreManifestError(code);
    if (Object.keys(value).some((k) => !members.includes(k))) throw new ErpRestoreManifestError('UNKNOWN_MEMBER');
    return value as Record<string, unknown>;
}

function matching(value: unknown, pattern: RegExp, code: string): string {
    if (typeof value !== 'string' || !pattern.test(value)) throw new ErpRestoreManifestError(code);
    return value;
}

function whole(value: unknown, least: number, code: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < least || value > ERP_NUMBER_MAX) throw new ErpRestoreManifestError(code);
    return value;
}

function oneOf<T extends string>(codes: readonly T[], value: unknown, code: string): T {
    const found = codes.find((c) => c === value);
    if (!found) throw new ErpRestoreManifestError(code);
    return found;
}

const EFFECT_MEMBERS = [
    'kind', 'bookId', 'reference', 'sourceReference', 'day', 'documentNumber', 'documentKind', 'voidCode', 'contentSha256', 'artifactSha256', 'grossMinor',
] as const;
const DOCUMENT_ONLY = ['documentNumber', 'documentKind', 'voidCode', 'contentSha256', 'artifactSha256', 'grossMinor'] as const;

/** One line of the manifest, checked. Also how a person names an effect found later. */
export function parseErpRestoreEffect(value: unknown): ErpRestoreManifestEffect {
    const e = record(value, EFFECT_MEMBERS, 'EFFECT');
    const kind = oneOf(ERP_LOST_EFFECT_KINDS, e.kind, 'EFFECT_KIND');
    const of = {
        kind,
        bookId: matching(e.bookId, RECORD_ID, 'EFFECT_BOOK'),
        reference: matching(e.reference, ERP_EFFECT_REFERENCE, 'EFFECT_REFERENCE'),
        sourceReference: matching(e.sourceReference, ERP_EFFECT_REFERENCE, 'EFFECT_SOURCE'),
        day: isDay(e.day) ? e.day : ((): never => { throw new ErpRestoreManifestError('EFFECT_DAY'); })(),
    };
    if (kind !== 'SALES_DOCUMENT') {
        if (DOCUMENT_ONLY.some((m) => e[m] !== undefined)) throw new ErpRestoreManifestError('EFFECT_NOT_A_DOCUMENT');
        return of;
    }
    return {
        ...of,
        documentNumber: whole(e.documentNumber, 1, 'EFFECT_NUMBER'),
        documentKind: e.documentKind === undefined ? 'INVOICE' : oneOf(ERP_LOST_DOCUMENT_KINDS, e.documentKind, 'EFFECT_DOCUMENT_KIND'),
        ...(e.voidCode === undefined ? {} : { voidCode: oneOf(ERP_LOST_DOCUMENT_VOIDS, e.voidCode, 'EFFECT_VOID') }),
        ...(e.contentSha256 === undefined ? {} : { contentSha256: matching(e.contentSha256, HASH, 'EFFECT_HASH') }),
        ...(e.artifactSha256 === undefined ? {} : { artifactSha256: matching(e.artifactSha256, HASH, 'EFFECT_HASH') }),
        ...(e.grossMinor === undefined ? {} : { grossMinor: whole(e.grossMinor, 1, 'EFFECT_GROSS') }),
    };
}

/** What one effect is stored under: a batch pays several things, and each is settled on its own. */
export function lostEffectReference(e: Pick<ErpRestoreManifestEffect, 'kind' | 'reference' | 'sourceReference'>): string {
    return e.kind === 'PAYMENT_BATCH' ? `${e.reference}:${e.sourceReference}` : e.reference;
}

/** The batch and the item of a stored payment effect. */
export function paymentEffectBatch(effectReference: string, sourceReference: string): string {
    return effectReference.slice(0, effectReference.length - sourceReference.length - 1);
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Parse a manifest strictly: an unknown member, a line without its facts, a repeated number or a list too long is refused. */
export function parseErpRestoreManifest(value: unknown): ErpRestoreManifest {
    const v = record(value, ['contract', 'books', 'effects'], 'SHAPE');
    if (v.contract !== ERP_RESTORE_MANIFEST_CONTRACT) throw new ErpRestoreManifestError('CONTRACT');
    if (!Array.isArray(v.books) || v.books.length > ERP_RESTORE_MANIFEST_MAX) throw new ErpRestoreManifestError('BOOKS');
    if (!Array.isArray(v.effects) || v.effects.length > ERP_RESTORE_MANIFEST_MAX) throw new ErpRestoreManifestError('EFFECTS');
    const highest = new Map<string, number>();
    for (const one of v.books) {
        const b = record(one, ['bookId', 'highestNumber'], 'BOOKS');
        const bookId = matching(b.bookId, RECORD_ID, 'BOOK_ID');
        if (highest.has(bookId)) throw new ErpRestoreManifestError('BOOK_TWICE');
        highest.set(bookId, whole(b.highestNumber, 0, 'BOOK_HIGHEST'));
    }
    const effects = v.effects.map(parseErpRestoreEffect);
    const named = new Set<string>();
    const numbers = new Set<string>();
    for (const e of effects) {
        const key = `${e.kind} ${lostEffectReference(e)}`;
        if (named.has(key)) throw new ErpRestoreManifestError('EFFECT_TWICE');
        named.add(key);
        const top = highest.get(e.bookId);
        if (top === undefined) throw new ErpRestoreManifestError('EFFECT_BOOK_UNLISTED');
        if (e.documentNumber === undefined) continue;
        if (e.documentNumber > top) throw new ErpRestoreManifestError('BOOK_HIGHEST');
        const number = `${e.bookId} ${e.documentNumber}`;
        if (numbers.has(number)) throw new ErpRestoreManifestError('NUMBER_TWICE');
        numbers.add(number);
    }
    return {
        contract: ERP_RESTORE_MANIFEST_CONTRACT,
        books: [...highest].map(([bookId, highestNumber]) => ({ bookId, highestNumber })).sort((a, b) => byText(a.bookId, b.bookId)),
        effects: [...effects].sort((a, b) => byText(`${a.kind} ${lostEffectReference(a)}`, `${b.kind} ${lostEffectReference(b)}`)),
    };
}

const COUNT_NAME: Readonly<Record<ErpLostEffectKind, string>> = {
    SALES_DOCUMENT: 'salesDocuments', PAYMENT_BATCH: 'payments', FILING: 'filings', DECLARATION: 'declarations', REGISTER_RECORD: 'registerRecords',
};

/** What a manifest names, counted: every kind, or only those a reader may see. */
export function manifestCounts(manifest: ErpRestoreManifest, kinds: readonly ErpLostEffectKind[] = ERP_LOST_EFFECT_KINDS): Record<string, number> {
    const counts: Record<string, number> = { books: manifest.books.length };
    for (const kind of kinds) counts[COUNT_NAME[kind]] = manifest.effects.filter((e) => e.kind === kind).length;
    return counts;
}

// ─── Checks ──────────────────────────────────────────────────────────────────

export const ERP_RESTORE_CHECK_KINDS = ['DOCUMENTS', 'PAYMENTS', 'FILINGS', 'PAYROLL', 'STOCK', 'OBJECTS'] as const;
export type ErpRestoreCheckKind = (typeof ERP_RESTORE_CHECK_KINDS)[number];

export const ERP_RESTORE_CHECK_CODES = [
    /** Something that left ERP is not settled yet. */
    'LOST_EFFECT_OPEN',
    /** A number up to the highest given has no document and no settled effect. */
    'NUMBER_UNEXPLAINED',
    /** A document here carries a number that was settled as given to another. */
    'NUMBER_GIVEN_TWICE',
    /** A document recorded again is not posted, or a document and its journal do not agree. */
    'JOURNAL_MISSING',
    /** More documents than one check reads: the rest were not checked. */
    'DOCUMENTS_TRUNCATED',
    /** A payment that was on its way still waits for what the bank did. */
    'PAYMENT_UNRESOLVED',
    /** A filing that was on its way still waits for what the portal shows. */
    'FILING_UNRESOLVED',
    /** A payroll or НОИ declaration that was on its way still waits for its answer. */
    'DECLARATION_UNRESOLVED',
    /** A register record that was handed in still waits for its answer. */
    'REGISTER_RECORD_UNRESOLVED',
    /** A warehouse's balances are not what its movements add up to. */
    'STOCK_DIFFERS',
    /** More warehouses than one check reads: the rest were not checked. */
    'STOCK_TRUNCATED',
    /** A stored file cannot be read. */
    'OBJECT_MISSING',
    /** A stored file is not what was stored. */
    'OBJECT_ALTERED',
] as const;
export type ErpRestoreCheckCode = (typeof ERP_RESTORE_CHECK_CODES)[number];

/** The most ids one check names. */
export const ERP_RESTORE_CHECK_IDS_MAX = 20;

export interface ErpRestoreCheck {
    kind: ErpRestoreCheckKind;
    passed: boolean;
    codes: ErpRestoreCheckCode[];
    /** What the check counted. Counts only, never a person's details. */
    counts: Record<string, number>;
    ids?: string[];
    /** SHA-256 over the sorted `<id>:<sha256>` lines of the files checked. */
    digest?: string;
}

/** A check from what it found: passed only with no code. */
export function restoreCheck(
    kind: ErpRestoreCheckKind, codes: readonly ErpRestoreCheckCode[], counts: Record<string, number>, ids: readonly string[] = [], digest?: string,
): ErpRestoreCheck {
    const unique = [...new Set(codes)];
    return {
        kind, passed: unique.length === 0, codes: unique, counts,
        ...(ids.length > 0 ? { ids: [...new Set(ids)].slice(0, ERP_RESTORE_CHECK_IDS_MAX) } : {}),
        ...(digest ? { digest } : {}),
    };
}

/** Whether a set of checks releases a hold: every kind exactly once, and every one passed. A missing kind is never a pass. */
export function restoreChecksPass(checks: readonly ErpRestoreCheck[]): boolean {
    if (checks.length !== ERP_RESTORE_CHECK_KINDS.length) return false;
    return ERP_RESTORE_CHECK_KINDS.every((kind) => {
        const of = checks.filter((c) => c.kind === kind);
        return of.length === 1 && of[0].passed && of[0].codes.length === 0;
    });
}

/**
 * What no check can see: the restored database does not know which cash
 * vouchers and which stock movements it lost, and no manifest names them. The
 * owner compares both with the papers and names where each comparison is kept.
 */
export interface ErpRestoreSignOff {
    readonly cash: string;
    readonly stock: string;
}

/** What a hold keeps: its last checks and, once released, the sign-off. */
export interface ErpRestoreChecksRecord {
    readonly checks: readonly ErpRestoreCheck[];
    readonly signOff: ErpRestoreSignOff | null;
}

export function readRestoreChecks(stored: unknown): ErpRestoreChecksRecord | null {
    if (Array.isArray(stored)) return { checks: stored as ErpRestoreCheck[], signOff: null };
    return stored ? (stored as ErpRestoreChecksRecord) : null;
}

export interface NumberWindow {
    /** The highest number given at or before the restore point, or null when the book had given none. */
    readonly lastKept: number | null;
    /** The highest number ever given, from the manifest and from the documents here. */
    readonly highest: number;
    /** The numbers after `lastKept` a document here carries. */
    readonly carried: readonly number[];
    /** The numbers of effects settled without a document here. */
    readonly settled: readonly number[];
    /** The numbers of effects nobody settled yet. */
    readonly open: readonly number[];
}

/**
 * How many numbers given after the restore point nothing accounts for, and the
 * first of them. A number an open effect names is reported as that effect, not
 * again here. A book that had given none starts at the lowest number named, so
 * a series that begins at 500 is not read as 499 lost documents.
 */
export function unexplainedNumbers(w: NumberWindow): { count: number; first: number | null } {
    const named = [...new Set([...w.carried, ...w.settled, ...w.open])];
    const from = w.lastKept ?? Math.max(0, (named.length > 0 ? Math.min(...named) : w.highest) - 1);
    const inside = named.filter((n) => n > from && n <= w.highest).sort((a, b) => a - b);
    const count = Math.max(0, w.highest - from) - inside.length;
    if (count <= 0) return { count: 0, first: null };
    let first = from + 1;
    for (const n of inside) {
        if (n !== first) break;
        first += 1;
    }
    return { count, first };
}
