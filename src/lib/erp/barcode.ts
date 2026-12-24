/**
 * Barcodes as ERP stores and looks them up (Inflect Business P25.1a). Pure.
 *
 * A code is 1 to 64 printable ASCII characters. When it is digits only and as
 * long as an EAN-8, a UPC-A or an EAN-13, its GS1 check digit must be right: a
 * mistyped retail code is refused where it is entered, not where a scan finds
 * the wrong goods. A UPC-A is stored as the EAN-13 it is (a leading zero),
 * because scanners report the same label either way and both must find it.
 */

export type BarcodeResult = { ok: true; barcode: string } | { ok: false; failure: 'INVALID' | 'CHECK_DIGIT' };

export const BARCODE_MAX_LENGTH = 64;

/** The GS1 check digit of the digits before it: weights 3, 1, 3 … from the right. */
export function gs1CheckDigit(body: string): number {
    let sum = 0;
    for (let i = 0; i < body.length; i++) {
        sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
    }
    return (10 - (sum % 10)) % 10;
}

/** A typed or scanned code in its stored form. A scanner's trailing newline is not part of it. */
export function parseBarcode(value: unknown): BarcodeResult {
    const code = typeof value === 'string' ? value.trim() : '';
    if (code.length < 1 || code.length > BARCODE_MAX_LENGTH || !/^[\x20-\x7e]+$/.test(code)) {
        return { ok: false, failure: 'INVALID' };
    }
    if (/^(?:\d{8}|\d{12}|\d{13})$/.test(code)) {
        if (gs1CheckDigit(code.slice(0, -1)) !== Number(code.slice(-1))) return { ok: false, failure: 'CHECK_DIGIT' };
        return { ok: true, barcode: code.length === 12 ? `0${code}` : code };
    }
    return { ok: true, barcode: code };
}
