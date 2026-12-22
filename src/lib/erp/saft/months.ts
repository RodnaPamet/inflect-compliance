/** Month codes for the SAF-T export (Inflect Business P19). Pure. */

/** The month before `YYYY-MM`. */
export function previousPeriodOf(label: string): string {
    const [year, month] = [Number(label.slice(0, 4)), Number(label.slice(5))];
    return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}
