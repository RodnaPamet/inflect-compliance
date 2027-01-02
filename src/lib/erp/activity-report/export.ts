/**
 * A stored activity report worksheet as a CSV file to copy from (Inflect
 * Business P35.1), one row per code of the survey's form. Cells go through the
 * shared writer, which keeps a spreadsheet from reading one as a formula.
 */
import { csvForLocale, toCsv } from '@/lib/csv/format-csv';
import { markedRows } from '../cutover/test-mark';
import type { StatementLanguage } from '../statements/export';
import type { ActivityCellFrom, ActivityContent } from './worksheet';

const HEAD: Readonly<Record<StatementLanguage, (year: number) => string[]>> = {
    bg: (y) => ['Код', 'Показател', `${y} (хил. евро)`, `${y - 1} (хил. евро)`, 'Откъде'],
    en: (y) => ['Code', 'Line', `${y} (thousand euro)`, `${y - 1} (thousand euro)`, 'From'],
};
const FROM: Readonly<Record<StatementLanguage, Readonly<Record<ActivityCellFrom, string>>>> = {
    bg: { STATEMENTS: 'от отчета', ADDED_UP: 'сбор', STATED: 'въведено', NOT_STATED: 'не е въведено' },
    en: { STATEMENTS: 'statements', ADDED_UP: 'added up', STATED: 'stated', NOT_STATED: 'not stated' },
};

export function activityCsv(content: ActivityContent, lang: StatementLanguage, rehearsal = false): string {
    const rows = content.figures.map((f) => [f.code, f.label[lang], f.now, f.before, FROM[lang][f.from]]);
    return csvForLocale(toCsv(markedRows([HEAD[lang](content.fiscalYear), ...rows], rehearsal)), lang);
}
