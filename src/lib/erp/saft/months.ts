/**
 * Month codes for the SAF-T export (Inflect Business P19). Pure and
 * client-safe, which is why these are not the ledger's own `periodBounds` and
 * `nextPeriodCode`: that module reaches `node:crypto`. A test holds the two
 * equal.
 */
import { addCalendarDays } from '@/lib/working-days';

/** The month before `YYYY-MM`. */
export function previousPeriodOf(label: string): string {
    const [year, month] = [Number(label.slice(0, 4)), Number(label.slice(5))];
    return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

/** The month after `YYYY-MM`. */
export function nextPeriodOf(label: string): string {
    const [year, month] = [Number(label.slice(0, 4)), Number(label.slice(5))];
    return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
}

/** The last day of `YYYY-MM`. */
export function lastDayOf(label: string): string {
    return addCalendarDays(`${nextPeriodOf(label)}-01`, -1);
}
