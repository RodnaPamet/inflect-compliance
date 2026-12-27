/**
 * What a document in another currency comes to in the ledger's euro
 * (Inflect Business P19). Its entry holds the whole of it at one rate; the
 * file repeats that figure and puts the document's own amount and the rate
 * beside it. The parts are converted one by one and the last cent goes to
 * the largest line, so the lines always add up to what was booked.
 */
import { convertMinor } from '@/lib/erp/ledger';
import type { SaftStated } from '@/lib/erp/saft/records';

/** A document's entry on the customer's or supplier's account, and its tax; a sale and a bill are both positive here. */
export interface BookedDocument {
    /** Null when the entry holds the document in more than one amount, currency or rate. */
    readonly party: { readonly minor: number; readonly statedMinor: number; readonly currency: string; readonly rate: string } | null;
    /** Null when the tax has no line of its own. */
    readonly vatMinor: number | null;
}

export interface DocumentPart {
    /** As the document says it. */
    readonly netMinor: number;
    readonly vatMinor: number;
    /** The tax the VAT return holds for the line, in euro; null when no decision says. */
    readonly decidedVatMinor: number | null;
    /** The buyer charges this line's tax, so the document's total does not hold it. */
    readonly selfCharged: boolean;
}

export interface ConvertedPart {
    readonly netMinor: number;
    readonly vatMinor: number;
    readonly netStated: SaftStated;
    readonly vatStated: SaftStated | null;
}

const at = (minor: number, rate: string): number => (minor < 0 ? -convertMinor(-minor, rate) : convertMinor(minor, rate));
const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

/** Each part at the rate, and the difference to the whole on the largest part. */
function shared(parts: readonly number[], rate: string, whole: number): number[] {
    const out = parts.map((p) => at(p, rate));
    const largest = parts.reduce((best, p, i) => (Math.abs(p) > Math.abs(parts[best]) ? i : best), 0);
    if (out.length > 0) out[largest] += whole - sum(out);
    return out;
}

/** The document's lines in euro, or null when its entry does not hold the document as it reads. */
export function convertDocument(currency: string, parts: readonly DocumentPart[], booked: BookedDocument): ConvertedPart[] | null {
    const own = parts.map((p) => (p.selfCharged ? 0 : p.vatMinor));
    const gross = sum(parts.map((p) => p.netMinor)) + sum(own);
    const { party } = booked;
    if (!party || party.currency !== currency || party.statedMinor !== gross) return null;
    const decided = parts.map((p) => p.decidedVatMinor);
    const known = decided.every((v): v is number => v !== null);
    const ownVat = known ? decided.map((v, i) => (parts[i].selfCharged ? 0 : v))
        : shared(own, party.rate, sum(own) === 0 ? 0 : booked.vatMinor ?? at(sum(own), party.rate));
    const nets = shared(parts.map((p) => p.netMinor), party.rate, party.minor - sum(ownVat));
    const stated = (amountMinor: number): SaftStated => ({ currency, amountMinor, rate: party.rate });
    return parts.map((p, i) => ({
        netMinor: nets[i], vatMinor: p.selfCharged ? p.decidedVatMinor ?? 0 : ownVat[i],
        netStated: stated(p.netMinor), vatStated: p.selfCharged ? null : stated(p.vatMinor),
    }));
}
