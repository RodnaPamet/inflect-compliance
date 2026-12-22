/** What the file must be: the kind, period, taxpayer and name the caller asked for. */

export type SaftExpected = { datasetKind: 'MONTHLY' | 'ANNUAL' | 'ON_DEMAND'; periodLabel: string; taxpayerId: string; fileName: string };
export type Period = { readonly from: string; readonly to: string };

const two = (value: number) => String(value).padStart(2, '0');

export function monthEnd(year: number, month: number): number {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const isDay = (value: string) => {
    const [year, month, day] = value.split('-').map(Number);
    return month >= 1 && month <= 12 && day >= 1 && day <= monthEnd(year, month);
};

/** The days a period label covers, or null when it is not a label of this kind. */
export function periodOf(expected: SaftExpected): Period | null {
    const { datasetKind, periodLabel } = expected;
    if (datasetKind === 'MONTHLY') {
        const match = /^([1-9][0-9]{3})-(0[1-9]|1[0-2])$/.exec(periodLabel);
        return match ? { from: `${periodLabel}-01`, to: `${periodLabel}-${two(monthEnd(Number(match[1]), Number(match[2])))}` } : null;
    }
    if (datasetKind === 'ANNUAL') return /^[1-9][0-9]{3}$/.test(periodLabel) ? { from: `${periodLabel}-01-01`, to: `${periodLabel}-12-31` } : null;
    const match = /^([1-9][0-9]{3}-[0-9]{2}-[0-9]{2})\.\.([1-9][0-9]{3}-[0-9]{2}-[0-9]{2})$/.exec(periodLabel);
    return match && isDay(match[1]) && isDay(match[2]) && match[1] <= match[2] ? { from: match[1], to: match[2] } : null;
}

/** The one name Annex 3 gives a file of this kind, period and taxpayer. */
export function fileNameOf(kind: SaftExpected['datasetKind'], period: Period, taxpayerId: string): string {
    const [year, month] = period.from.split('-');
    if (kind === 'MONTHLY') return `${taxpayerId}_${month}_${year}.xml`;
    if (kind === 'ANNUAL') return `${taxpayerId}_${year}.xml`;
    const turned = (day: string) => day.split('-').reverse().join('_');
    return `${taxpayerId}_${turned(period.from)}_${turned(period.to)}.xml`;
}
