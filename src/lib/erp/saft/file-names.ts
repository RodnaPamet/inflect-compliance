/** What НАП's portal expects a SAF-T file to be called (Annex 3, I.2). Pure and client-safe. */

const day = (iso: string): string => `${iso.slice(8, 10)}_${iso.slice(5, 7)}_${iso.slice(0, 4)}`;

/**
 * `<ЕИК>_MM_YYYY.xml`, `<ЕИК>_YYYY.xml` or `<ЕИК>_DD_MM_YYYY_DD_MM_YYYY.xml`.
 * A branch files with its company, so a 13-digit number is cut to the
 * company's nine.
 */
export function saftFileName(taxpayerId: string, periodLabel: string): string {
    const id = companyDigits(taxpayerId);
    if (/^\d{4}$/.test(periodLabel)) return `${id}_${periodLabel}.xml`;
    if (/^\d{4}-\d{2}$/.test(periodLabel)) return `${id}_${periodLabel.slice(5)}_${periodLabel.slice(0, 4)}.xml`;
    const [from, to] = periodLabel.split('..');
    return `${id}_${day(from)}_${day(to)}.xml`;
}

/** The digits of a ЕИК, a branch's reduced to its company's nine. */
export function companyDigits(taxpayerId: string): string {
    const digits = taxpayerId.replace(/\D/g, '');
    return digits.length === 13 ? digits.slice(0, 9) : digits;
}
