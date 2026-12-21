/**
 * ERP's value rules (Inflect Business P14): how a name is keyed for search and
 * the duplicate check, and how a country, a currency, a decimal amount and a
 * registration number are normalised before they are stored. Pure, and ERP's
 * own: ERP shares no code with CRM.
 */

/** A name lower-cased, Latin diacritics removed, spaces collapsed; Cyrillic kept as written. */
export function erpNameKey(value: string | null | undefined): string {
    if (!value) return '';
    return value
        .normalize('NFKD')
        .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
        .normalize('NFC')
        .toLowerCase()
        .replace(/[\s\u00a0]+/g, ' ')
        .trim();
}

/** ISO 3166-1 alpha-2, upper case, or null. */
export function erpCountryCode(value: string | null | undefined): string | null {
    const code = (value ?? '').trim().toUpperCase();
    return /^[A-Z]{2}$/.test(code) ? code : null;
}

/** ISO 4217, upper case, or null. */
export function erpCurrency(value: string | null | undefined): string | null {
    const code = (value ?? '').trim().toUpperCase();
    return /^[A-Z]{3}$/.test(code) ? code : null;
}

/** Decimal text in major units (`12`, `12.5`, `0.000001`), or null. Never a float. */
export function erpDecimal(value: string | number | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const text = String(value).trim().replace(',', '.');
    return /^[0-9]{1,12}(\.[0-9]{1,6})?$/.test(text) ? text : null;
}

/**
 * A VAT or company registration number as stored: upper case, letters and
 * digits only, without the country prefix when it repeats the country
 * (`BG 123 456 789` in BG is `123456789`). Null when nothing usable is left.
 */
export function erpRegistrationNumber(value: string | null | undefined, countryCode: string): string | null {
    let text = (value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (countryCode && text.startsWith(countryCode) && text.length > countryCode.length + 1) {
        text = text.slice(countryCode.length);
    }
    return /^[A-Z0-9]{2,20}$/.test(text) ? text : null;
}

/** Percentage text (`20`, `9`, `0`, `20.5`) as basis points 0..10000, or null. */
export function erpPercentToBp(value: string | number | null | undefined): number | null {
    const text = erpDecimal(value);
    if (text === null) return null;
    const [whole, fraction = ''] = text.split('.');
    if (fraction.length > 2) return null;
    const bp = Number(whole) * 100 + Number((fraction + '00').slice(0, 2));
    return bp >= 0 && bp <= 10000 ? bp : null;
}
