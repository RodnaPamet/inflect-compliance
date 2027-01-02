/**
 * How a margin's figures are written (Infleqt Audit 8H), in one place for the page, the Excel
 * file's words and the PDF, so that what an export says is what the screen says.
 *
 * The rules, also in the help guide (`docs/user/how-to/audit-firm/work-out-margins.md`, "How the figures are worked out"):
 *   - An amount is kept in whole millionths and written to the cent, half away from zero, from its
 *     decimal text: `Intl` reads a numeric string without making it a float.
 *   - A margin rate is worked out in tenths of a percent, half away from zero (`marginPercent`),
 *     and written with one decimal; a figure with no rate says why instead.
 *   - An amount is in the sales file's currency. Purchase costs in the other of levs and euros
 *     are turned at the fixed rate before anything is added up (`LEV_FOR_ONE_EURO`).
 */
import { marginPercent, type MarginFigure, type MarginPeriod, type MarginWhyNot } from './margin';

/** The formats of one language. */
export function marginText(locale: string) {
    const inCents = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'negative' });
    const inTenths = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'negative' });
    const exactly = (amount: string) => amount as Intl.StringNumericLiteral;
    return {
        /** An amount to the cent, with its currency when there is one. */
        cents: (amount: string, currency: string | null) => `${inCents.format(exactly(amount))}${currency ? ` ${currency}` : ''}`,
        /** A figure's margin rate as written, or why it has none. */
        rate: (figure: Pick<MarginFigure, 'lines' | 'revenueLines' | 'costedLines' | 'revenue' | 'margin'>): { text: string; why: null } | { text: null; why: MarginWhyNot } => {
            const { percent, why } = marginPercent(figure);
            return percent === null ? { text: null, why: why ?? 'COST_INCOMPLETE' } : { text: `${inTenths.format(exactly(percent))}%`, why: null };
        },
        /** A period by its first day: the month, the quarter or the year. */
        periodName: (startOn: string, period: MarginPeriod) => {
            const [year, month] = [Number(startOn.slice(0, 4)), Number(startOn.slice(5, 7))];
            if (period === 'YEAR') return String(year);
            if (period === 'QUARTER') return `Q${Math.ceil(month / 3)} ${year}`;
            return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
        },
    };
}
export type MarginText = ReturnType<typeof marginText>;
