/**
 * Supplier bills (Inflect Business P16.2): what an OCR reading says, how it
 * is checked, and what a person must review before a bill is approved.
 *
 * Pure: no database, no network. The OCR provider here is SYNTHETIC: it reads
 * a plain-text fixture of `KEY: value @confidence` lines in process, and reads
 * nothing from any other file, so every field of a PDF or an image comes back
 * empty with no confidence and a person types it. A real OCR provider is a
 * new sub-processor and is not built (`ERP_EXTERNAL_OCR_ACTIVE`).
 *
 * A reading is never trusted. Every field carries a confidence; a total that
 * does not agree with its lines, a bank account whose check digits fail, a
 * bank account other than the supplier's last approved one, a supplier tax
 * number the named supplier does not hold and a bill number the supplier
 * already sent are each a review flag, and approval needs every flag
 * acknowledged by name.
 */
import { createHash } from 'node:crypto';
import { priceSale, ERP_VAT_RATES_BP, type SaleLine } from './routing';
import { isCalendarDay } from './books';
import { parseAmountMinor } from './ledger';

/** The in-process provider's name, recorded on every bill it read. */
export const ERP_SYNTHETIC_OCR_PROVIDER = 'SYNTHETIC/1';

/** Below this confidence (basis points of 10,000) a field needs review. */
export const ERP_BILL_CONFIDENCE_FLOOR_BP = 9000;

/** The most bytes a supplier document may have. */
export const ERP_BILL_MAX_BYTES = 10 * 1024 * 1024;

/** The kinds of file a supplier document may be. */
export const ERP_BILL_MIME_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'text/plain'] as const;

/** The review flags, a closed list (a CHECK holds the same). */
export const ERP_BILL_FLAGS = [
    'LOW_CONFIDENCE',
    'TOTALS_MISMATCH',
    'IBAN_INVALID',
    'IBAN_CHANGED',
    'SUPPLIER_MISMATCH',
    'DUPLICATE_NUMBER',
] as const;
export type ErpBillFlag = (typeof ERP_BILL_FLAGS)[number];

/** Why a bill is rejected, a closed list. */
export const ERP_BILL_REJECT_CODES = ['DUPLICATE', 'NOT_OURS', 'ILLEGIBLE', 'WRONG_SUPPLIER', 'OTHER'] as const;
export type ErpBillRejectCode = (typeof ERP_BILL_REJECT_CODES)[number];

/** One line of a bill: net by VAT rate. */
export interface BillLine {
    readonly vatRateBp: number;
    readonly netMinor: number;
}

export interface ReadField<T> {
    readonly value: T | null;
    readonly confidenceBp: number;
}

/** What the provider read. The bank account is only ever in memory. */
export interface BillReading {
    readonly provider: string;
    readonly supplierVat: ReadField<string>;
    readonly billNumber: ReadField<string>;
    readonly documentDay: ReadField<string>;
    readonly dueDay: ReadField<string>;
    readonly currency: ReadField<string>;
    readonly iban: ReadField<string>;
    readonly lines: ReadField<BillLine[]>;
    readonly totalNetMinor: ReadField<number>;
    readonly totalVatMinor: ReadField<number>;
    readonly totalGrossMinor: ReadField<number>;
}

/** The provider's interface. */
export interface ErpOcrProvider {
    readonly name: string;
    read(bytes: Uint8Array, mimeType: string): BillReading;
}

const NONE = { value: null, confidenceBp: 0 } as const;

function emptyReading(provider: string): BillReading {
    return {
        provider, supplierVat: NONE, billNumber: NONE, documentDay: NONE, dueDay: NONE, currency: NONE, iban: NONE,
        lines: NONE, totalNetMinor: NONE, totalVatMinor: NONE, totalGrossMinor: NONE,
    };
}

/** An amount as decimal text, zero allowed, or null. */
export function parseAmountOrZero(text: string): number | null {
    if (/^0(\.0{1,2})?$/.test(text)) return 0;
    return parseAmountMinor(text);
}

function confidenceOf(raw: string | undefined): number {
    if (raw === undefined) return 10000;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= 10000 ? n : 0;
}

/**
 * The synthetic provider: a text fixture, one field per line, an optional
 * `@confidence` in basis points (default 10,000). `LINE: <rateBp> <net>`
 * may repeat. A value it cannot parse is read as missing, never guessed.
 */
export const syntheticOcrProvider: ErpOcrProvider = {
    name: ERP_SYNTHETIC_OCR_PROVIDER,
    read(bytes: Uint8Array, mimeType: string): BillReading {
        if (mimeType !== 'text/plain') return emptyReading(ERP_SYNTHETIC_OCR_PROVIDER);
        const text = Buffer.from(bytes).toString('utf8');
        const fields = new Map<string, { value: string; confidenceBp: number }>();
        const lines: BillLine[] = [];
        let linesOk = true;
        let linesConfidence = 10000;
        for (const rawLine of text.split(/\r?\n/).slice(0, 400)) {
            const m = /^([A-Z_]{2,20}):\s*(.*?)\s*(?:@(\d{1,5}))?\s*$/.exec(rawLine.trim());
            if (!m) continue;
            const [, key, value, conf] = m;
            if (key === 'LINE') {
                const parts = value.split(/\s+/);
                const rate = Number(parts[0]);
                const net = parts.length === 2 ? parseAmountMinor(parts[1]) : null;
                if (!(ERP_VAT_RATES_BP as readonly number[]).includes(rate) || net === null) linesOk = false;
                else lines.push({ vatRateBp: rate, netMinor: net });
                linesConfidence = Math.min(linesConfidence, confidenceOf(conf));
                continue;
            }
            if (!fields.has(key)) fields.set(key, { value, confidenceBp: confidenceOf(conf) });
        }
        const text1 = (key: string, accept: (v: string) => boolean): ReadField<string> => {
            const f = fields.get(key);
            return f && accept(f.value) ? { value: f.value, confidenceBp: f.confidenceBp } : NONE;
        };
        const amount = (key: string): ReadField<number> => {
            const f = fields.get(key);
            const v = f ? parseAmountOrZero(f.value) : null;
            return f && v !== null ? { value: v, confidenceBp: f.confidenceBp } : NONE;
        };
        return {
            provider: ERP_SYNTHETIC_OCR_PROVIDER,
            supplierVat: text1('SUPPLIER_VAT', (v) => /^[A-Z]{2}[A-Z0-9]{2,13}$/.test(v)),
            billNumber: text1('NUMBER', (v) => v.length >= 1 && v.length <= 40),
            documentDay: text1('DATE', isCalendarDay),
            dueDay: text1('DUE', isCalendarDay),
            currency: text1('CURRENCY', (v) => /^[A-Z]{3}$/.test(v)),
            iban: text1('IBAN', (v) => v.length >= 5 && v.length <= 40),
            lines: linesOk && lines.length > 0 && lines.length <= 50 ? { value: lines, confidenceBp: linesConfidence } : NONE,
            totalNetMinor: amount('TOTAL_NET'),
            totalVatMinor: amount('TOTAL_VAT'),
            totalGrossMinor: amount('TOTAL'),
        };
    },
};

/** A bill number as compared: upper case, letters and digits, no leading zeros. */
export function billNumberKey(value: string | null | undefined): string | null {
    if (!value) return null;
    const folded = value.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+(?=.)/, '');
    return folded.length > 0 && folded.length <= 40 ? folded : null;
}

/** An IBAN without spaces, upper case. */
export function normaliseIban(value: string): string {
    return value.replace(/\s+/g, '').toUpperCase();
}

/** Whether an IBAN has a valid shape and ISO 13616 check digits (mod 97). */
export function ibanValid(value: string): boolean {
    const iban = normaliseIban(value);
    if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
    const moved = iban.slice(4) + iban.slice(0, 4);
    let rest = 0;
    for (const ch of moved) {
        const digits = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
        for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
    }
    return rest === 1;
}

/** The last four characters, which is all of an IBAN a bill keeps in clear. */
export function ibanTail(value: string): string {
    return normaliseIban(value).slice(-4);
}

/** Whether the declared totals agree with the lines, priced per rate. */
export function totalsAgree(
    lines: readonly BillLine[],
    declared: { netMinor: number | null; vatMinor: number | null; grossMinor: number | null },
): boolean {
    if (declared.grossMinor === null) return false;
    const priced = priceSale(lines.map((l): SaleLine => ({ label: '-', netMinor: l.netMinor, vatRateBp: l.vatRateBp })));
    if (declared.netMinor !== null && declared.netMinor !== priced.netMinor) return false;
    if (declared.vatMinor !== null && declared.vatMinor !== priced.vatMinor) return false;
    return declared.grossMinor === priced.grossMinor;
}

/** What the capture knows about the supplier and its earlier bills. */
export interface BillContext {
    /** The named supplier's tax numbers, country prefixed (`BG123456789`). */
    readonly supplierVatNumbers: readonly string[];
    /** The IBAN hash on the supplier's last approved bill, if any. */
    readonly lastApprovedIbanHash: string | null;
    /** Whether another live bill of the supplier carries the same number. */
    readonly sameNumberElsewhere: boolean;
}

/** The review flags of a reading, sorted as the closed list. */
export function readingFlags(
    reading: BillReading,
    context: BillContext,
    ibanHashOf: (iban: string) => string,
): ErpBillFlag[] {
    const flags = new Set<ErpBillFlag>();
    const checked: ReadonlyArray<ReadField<unknown>> = [
        reading.supplierVat, reading.billNumber, reading.documentDay, reading.dueDay, reading.currency,
        reading.lines, reading.totalGrossMinor,
    ];
    if (checked.some((f) => f.value === null || f.confidenceBp < ERP_BILL_CONFIDENCE_FLOOR_BP)) flags.add('LOW_CONFIDENCE');
    if (reading.iban.value !== null && reading.iban.confidenceBp < ERP_BILL_CONFIDENCE_FLOOR_BP) flags.add('LOW_CONFIDENCE');
    if (!reading.lines.value || !totalsAgree(reading.lines.value, {
        netMinor: reading.totalNetMinor.value, vatMinor: reading.totalVatMinor.value, grossMinor: reading.totalGrossMinor.value,
    })) flags.add('TOTALS_MISMATCH');
    if (reading.iban.value !== null) {
        if (!ibanValid(reading.iban.value)) flags.add('IBAN_INVALID');
        else if (context.lastApprovedIbanHash && ibanHashOf(normaliseIban(reading.iban.value)) !== context.lastApprovedIbanHash) {
            flags.add('IBAN_CHANGED');
        }
    }
    if (!reading.supplierVat.value || !context.supplierVatNumbers.includes(reading.supplierVat.value)) flags.add('SUPPLIER_MISMATCH');
    if (context.sameNumberElsewhere) flags.add('DUPLICATE_NUMBER');
    return ERP_BILL_FLAGS.filter((f) => flags.has(f));
}

/** A reading as stored: the bank account is reduced to its last four characters. */
export function storedReading(reading: BillReading) {
    const iban = reading.iban.value;
    return {
        provider: reading.provider,
        supplierVat: reading.supplierVat,
        billNumber: reading.billNumber,
        documentDay: reading.documentDay,
        dueDay: reading.dueDay,
        currency: reading.currency,
        ibanTail: { value: iban === null ? null : ibanTail(iban), confidenceBp: reading.iban.confidenceBp },
        ibanValid: iban === null ? null : ibanValid(iban),
        lines: reading.lines,
        totalNetMinor: reading.totalNetMinor,
        totalVatMinor: reading.totalVatMinor,
        totalGrossMinor: reading.totalGrossMinor,
    };
}
export type StoredBillReading = ReturnType<typeof storedReading>;

/** The fields a reviewer confirmed, compared with what was read. */
export interface ConfirmedBill {
    readonly billNumber: string;
    readonly documentDay: string;
    readonly dueDay: string;
    readonly currency: string;
    readonly lines: readonly BillLine[];
    readonly grossMinor: number;
    readonly ibanTail: string | null;
}

/** Which confirmed fields differ from the reading, sorted. */
export function correctedFields(reading: StoredBillReading, confirmed: ConfirmedBill): string[] {
    const out: string[] = [];
    if (billNumberKey(reading.billNumber.value) !== billNumberKey(confirmed.billNumber)) out.push('billNumber');
    if (reading.documentDay.value !== confirmed.documentDay) out.push('documentDay');
    if (reading.dueDay.value !== confirmed.dueDay) out.push('dueDay');
    if (reading.currency.value !== confirmed.currency) out.push('currency');
    if (reading.ibanTail.value !== confirmed.ibanTail) out.push('iban');
    const same = (a: readonly BillLine[] | null, b: readonly BillLine[]) => !!a
        && JSON.stringify(sortLines(a)) === JSON.stringify(sortLines(b));
    if (!same(reading.lines.value, confirmed.lines)) out.push('lines');
    if (reading.totalGrossMinor.value !== confirmed.grossMinor) out.push('total');
    return out.sort();
}

/** Lines ordered by rate then net, so equal bills compare equal. */
export function sortLines(lines: readonly BillLine[]): BillLine[] {
    return [...lines].sort((a, b) => b.vatRateBp - a.vatRateBp || a.netMinor - b.netMinor)
        .map((l) => ({ vatRateBp: l.vatRateBp, netMinor: l.netMinor }));
}

/** The hex SHA-256 of a file's bytes. */
export function fileSha256(bytes: Uint8Array): string {
    return createHash('sha256').update(bytes).digest('hex');
}
