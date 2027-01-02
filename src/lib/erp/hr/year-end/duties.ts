/**
 * What an employer's settled year means in money (Inflect Business P32.3):
 * what to withhold or give back by 31 January, pay and declare by 25 February,
 * and set off against later payments. Pure. It moves nothing: a payslip, a
 * bank order, the ledger and declaration 6 do not know these amounts yet.
 */
import { yearDays } from './rules';

export interface TaxMonth { readonly month: string; readonly taxMinor: number }

export interface YearDuties {
    readonly withholdMinor: number;
    readonly refundMinor: number;
    readonly settleBy: string;
    readonly payBy: string;
    /** Declaration 6 with payment code 9 states December of the year (НАП's instructions for the form). */
    readonly declare: { readonly paymentCode: '9'; readonly month: string; readonly taxMinor: number; readonly dueOn: string } | null;
    /** What was given back, taken from the following months' tax one after another (чл. 49, ал. 7). */
    readonly setOff: ReadonlyArray<TaxMonth & { readonly setOffMinor: number; readonly payMinor: number }>;
    /** Still to set off against months not approved yet. */
    readonly waitingMinor: number;
}

export function yearDuties(taxYear: number, differences: readonly number[], later: readonly TaxMonth[]): YearDuties {
    const days = yearDays(taxYear);
    const withholdMinor = differences.reduce((n, d) => n + Math.max(0, d), 0);
    const refundMinor = differences.reduce((n, d) => n + Math.max(0, -d), 0);
    let waitingMinor = refundMinor;
    const setOff = [...later].sort((a, b) => (a.month < b.month ? -1 : 1)).flatMap((m) => {
        if (waitingMinor === 0 || m.taxMinor <= 0) return [];
        const setOffMinor = Math.min(waitingMinor, m.taxMinor);
        waitingMinor -= setOffMinor;
        return [{ ...m, setOffMinor, payMinor: m.taxMinor - setOffMinor }];
    });
    return {
        withholdMinor, refundMinor, settleBy: days.settleBy, payBy: days.payBy,
        declare: withholdMinor > 0 ? { paymentCode: '9', month: `${taxYear}-12`, taxMinor: withholdMinor, dueOn: days.payBy } : null, setOff, waitingMinor,
    };
}
