/**
 * The rows of part V of form 1010, keyed on their code (Inflect Business
 * P19). The code is the stable key; the number beside it moves between form
 * years, so it is held per form year.
 *
 * The 2024 form was read in full, and the 2025 numbers in НАП's own file
 * layout for that year (`dec92`): a new row 22 (code 8250), then the
 * unemployment relief (8240) before the loss (8210), which gained two lines
 * for losses from abroad (P35; the first version had those two swapped).
 */
import type { CitColumn } from './contract';

/** `SUM` holds nothing of its own; `PART` is an "of which" beneath its parent. */
export type CitRowKind = 'COMPUTED' | 'OWN' | 'SUM' | 'PART';

export interface CitRowRule {
    readonly code: string;
    readonly numbers: { readonly 2024: string | null; readonly 2025: string };
    readonly label: string;
    readonly article: string | null;
    readonly column: CitColumn;
    readonly kind: CitRowKind;
    readonly parent: string | null;
    /** Whether a person may state an amount on it: always, only as an addition to what is computed, or never. */
    readonly stated: 'YES' | 'ADDITION' | 'NO';
    /**
     * Whether a stated zero says something an empty row does not. Row 15 alone:
     * left empty the tax goes on whole, and a zero says foreign tax relief took
     * all of it. On every other row zero and nothing are the same amount.
     */
    readonly zeroAnswers: boolean;
}

type Numbers = string | readonly [string | null, string];

function row(
    column: CitColumn, code: string, numbers: Numbers, label: string, article: string | null = null,
    over: Partial<Pick<CitRowRule, 'kind' | 'parent' | 'stated' | 'zeroAnswers'>> = {},
): CitRowRule {
    const [y2024, y2025] = typeof numbers === 'string' ? [numbers, numbers] : numbers;
    const kind = over.kind ?? (column === 'HEAD' || column === 'TAIL' ? 'COMPUTED' : 'OWN');
    return {
        code, numbers: { 2024: y2024, 2025: y2025 }, label, article, column, kind, parent: over.parent ?? null,
        stated: over.stated ?? (kind === 'OWN' || kind === 'PART' ? 'YES' : 'NO'), zeroAnswers: over.zeroAnswers ?? false,
    };
}

const part = (parent: string) => ({ kind: 'PART' as const, parent });
const SUM = { kind: 'SUM' as const };
const YES = { stated: 'YES' as const };
const ADDITION = { stated: 'ADDITION' as const };
const NO = { stated: 'NO' as const };

const HEAD: readonly CitRowRule[] = [
    row('HEAD', '0100', '1', 'Общо приходи'),
    row('HEAD', '0111', '1.1.1', 'в т.ч. нетни приходи от продажби', null, { parent: '0100' }),
    row('HEAD', '0200', '2', 'Общо разходи'),
    row('HEAD', '0310', '3.1', 'Счетоводна печалба'),
    row('HEAD', '0320', '3.2', 'Счетоводна загуба'),
    row('HEAD', '0400', '4', 'Приходи, които не участват при определяне на данъчния финансов резултат', null, YES),
    row('HEAD', '0500', '5', 'Разходи, които не участват при определяне на данъчния финансов резултат', null, YES),
    row('HEAD', '0610', '6.1', 'Положителна разлика'),
    row('HEAD', '0620', '6.2', 'Отрицателна разлика'),
];

const INCREASES: readonly CitRowRule[] = [
    row('INCREASE', '7010', '1', 'Годишни счетоводни разходи за амортизации', 'чл. 54, ал. 2', ADDITION),
    row('INCREASE', '7020', '2', 'Счетоводна балансова стойност на отписани активи', 'чл. 66, ал. 1', ADDITION),
    row('INCREASE', '7030', '3', 'Разходи от последващи оценки на активи и пасиви', 'чл. 34', ADDITION),
    row('INCREASE', '7031', '3.1', 'в т.ч. от вземания, вкл. отписване като несъбираеми', 'чл. 34', part('7030')),
    row('INCREASE', '7040', '4', 'Признаване на непризнати приходи от последващи оценки', 'чл. 35'),
    row('INCREASE', '7050', '5', 'Неизплатени доходи на местни физически лица и осигуровки върху тях', 'чл. 42, ал. 1, 5 и 8'),
    row('INCREASE', '7060', '6', 'Непризнати разходи за лихви от слаба капитализация', 'чл. 43, ал. 1', NO),
    row('INCREASE', '7070', '7', 'Непризнато превишение на разходите по заеми', 'чл. 43а, ал. 1', NO),
    row('INCREASE', '7080', '8', 'Липси и брак', 'чл. 28', SUM),
    row('INCREASE', '7081', '8.1', 'Липси и брак, ред 8.1', 'чл. 28, ал. 1', part('7080')),
    row('INCREASE', '7082', '8.2', 'Липси и брак, ред 8.2', 'чл. 28, ал. 2', part('7080')),
    row('INCREASE', '7083', '8.3', 'ДДС върху липси и брак', 'чл. 28, ал. 4', part('7080')),
    row('INCREASE', '7084', '8.4', 'Липси и брак, ред 8.4', 'чл. 28, ал. 5', part('7080')),
    row('INCREASE', '7090', '9', 'Непризнати разходи по чл. 26', 'чл. 26', SUM),
    row('INCREASE', '7091', '9.1', 'Несвързани с дейността', 'чл. 26, т. 1', part('7090')),
    row('INCREASE', '7093', '9.2', 'Не са документално обосновани', 'чл. 26, т. 2', part('7090')),
    row('INCREASE', '7092', '9.3', 'Глоби, конфискации, санкции и лихви за просрочие', 'чл. 26, т. 6', part('7090')),
    row('INCREASE', '7094', '9.4', 'Скрито разпределение на печалбата', 'чл. 26, т. 11', part('7090')),
    row('INCREASE', '7095', '9.5', 'Бонуси по Закона за хазарта', 'чл. 26, т. 13', part('7090')),
    row('INCREASE', '7096', '9.6', 'Всички други по чл. 26', 'чл. 26', { ...part('7090'), ...ADDITION }),
    row('INCREASE', '7100', '10', 'Сума на задълженията', 'чл. 46, ал. 1'),
    row('INCREASE', '7110', '11', 'Експлоатационен лизинг: счетоводни разходи и загуби', 'чл. 11а', SUM),
    row('INCREASE', '7111', '11.1', 'Експлоатационен лизинг, ред 11.1', 'чл. 11а', part('7110')),
    row('INCREASE', '7112', '11.2', 'Експлоатационен лизинг, ред 11.2', 'чл. 11а', part('7110')),
    row('INCREASE', '7120', '12', 'Експлоатационен лизинг: приходи по СС 17', 'чл. 11а', SUM),
    row('INCREASE', '7121', '12.1', 'Експлоатационен лизинг, ред 12.1', 'чл. 11а', part('7120')),
    row('INCREASE', '7122', '12.2', 'Експлоатационен лизинг, ред 12.2', 'чл. 11а', part('7120')),
    row('INCREASE', '7130', '13', 'Техническа инфраструктура', 'чл. 69а, ал. 1'),
    row('INCREASE', '7140', '14', 'Хибридни несъответствия', 'чл. 47ж, 47з, 47к', SUM),
    ...['7141', '7142', '7143', '7144', '7145'].map((code, i) => row('INCREASE', code, `14.${i + 1}`, `Хибридни несъответствия, ред 14.${i + 1}`, 'чл. 47ж, 47з, 47к', part('7140'))),
    row('INCREASE', '7150', '15', 'Прехвърляне на активи', 'чл. 155а, ал. 1, т. 1'),
    row('INCREASE', '7160', '16', 'Изходящо данъчно облагане', 'чл. 155б'),
    row('INCREASE', '7170', '17', 'Преобразуване', 'чл. 156, ал. 1'),
    row('INCREASE', '7180', '18', 'Преобразуване', 'чл. 156, ал. 3, т. 2'),
    row('INCREASE', '7190', '19', 'Преобразуване', 'чл. 156, ал. 5, т. 1'),
    row('INCREASE', '7200', '20', 'Преобразуване', 'чл. 157'),
    row('INCREASE', '7210', '21', 'Други увеличения'),
    row('INCREASE', '0700', '7', 'Общо увеличения', null, { kind: 'COMPUTED' }),
];

const DECREASES: readonly CitRowRule[] = [
    row('DECREASE', '8010', '1', 'Годишни данъчни амортизации', 'чл. 54, ал. 1', ADDITION),
    row('DECREASE', '8020', '2', 'Данъчна стойност на отписани активи', 'чл. 66, ал. 2', ADDITION),
    row('DECREASE', '8030', '3', 'Приходи от последващи оценки на активи и пасиви', 'чл. 34'),
    row('DECREASE', '8031', '3.1', 'в т.ч. от вземания', 'чл. 34', part('8030')),
    row('DECREASE', '8040', '4', 'Признаване на непризнати разходи от последващи оценки', 'чл. 35, 37'),
    row('DECREASE', '8041', '4.1', 'в т.ч. от вземания', 'чл. 37', part('8040')),
    row('DECREASE', '8050', '5', 'Признаване на неизплатени доходи и осигуровки след плащане', 'чл. 42, ал. 3 и 6'),
    row('DECREASE', '8060', '6', 'Приходи или намалени разходи за неизплатени доходи', 'чл. 42, ал. 4 и 6'),
    row('DECREASE', '8070', '7', 'Признаване на лихви от слаба капитализация', 'чл. 43, ал. 2'),
    row('DECREASE', '8080', '8', 'Признаване на превишение на разходите по заеми', 'чл. 43а, ал. 5'),
    row('DECREASE', '8090', '9', 'Приходи по повод на непризнати липси и брак', 'чл. 29'),
    row('DECREASE', '8100', '10', 'Приходи по повод на непризнати разходи', 'чл. 27, ал. 1, т. 2'),
    row('DECREASE', '8101', [null, '10.1'], 'в т.ч. по чл. 26, т. 6', 'чл. 27, ал. 1, т. 2', part('8100')),
    row('DECREASE', '8102', [null, '10.2'], 'в т.ч. по чл. 26, т. 3, 4, 5, 8 и 10', 'чл. 27, ал. 1, т. 2', part('8100')),
    row('DECREASE', '8110', '11', 'Погасени задължения', 'чл. 46, ал. 3, т. 1'),
    row('DECREASE', '8120', '12', 'Приходи от отписани задължения', 'чл. 46, ал. 3, т. 2'),
    row('DECREASE', '8130', '13', 'Експлоатационен лизинг', 'чл. 11а', SUM),
    row('DECREASE', '8131', '13.1', 'Експлоатационен лизинг, ред 13.1', 'чл. 11а', part('8130')),
    row('DECREASE', '8132', '13.2', 'Експлоатационен лизинг, ред 13.2', 'чл. 11а', part('8130')),
    row('DECREASE', '8140', '14', 'Експлоатационен лизинг', 'чл. 11а', SUM),
    row('DECREASE', '8141', '14.1', 'Експлоатационен лизинг, ред 14.1', 'чл. 11а', part('8140')),
    row('DECREASE', '8142', '14.2', 'Експлоатационен лизинг, ред 14.2', 'чл. 11а', part('8140')),
    row('DECREASE', '8230', '15', 'Хибридни несъответствия', 'чл. 47ж'),
    ...['8150', '8160', '8170', '8180', '8190'].map((code, i) => row('DECREASE', code, String(16 + i), 'Прехвърляния и преобразуване', null)),
    row('DECREASE', '8200', '21', 'Преобразуване', 'чл. 157'),
    row('DECREASE', '8250', [null, '22'], 'Историческа цена на нематериален актив от развойна дейност', 'чл. 69'),
    row('DECREASE', '8240', '23', 'Наети безработни лица', 'чл. 177'),
    row('DECREASE', '8210', ['22', '24'], 'Приспадане на данъчна загуба', 'чл. 70-74', NO),
    row('DECREASE', '8211', ['22.1', '24.1'], 'в т.ч. от източник в страната', 'чл. 70-74', { ...part('8210'), ...NO }),
    row('DECREASE', '8212', [null, '24.2'], 'в т.ч. от чужбина, освобождаване с прогресия', 'чл. 73', { ...part('8210'), ...NO }),
    row('DECREASE', '8213', [null, '24.3'], 'в т.ч. от чужбина, данъчен кредит', 'чл. 73', { ...part('8210'), ...NO }),
    row('DECREASE', '8220', ['24', '25'], 'Други намаления'),
    row('DECREASE', '0800', '8', 'Общо намаления', null, { kind: 'COMPUTED' }),
];

const TAIL: readonly CitRowRule[] = [
    row('TAIL', '0900', '9', 'Печалби от чужбина, увеличение', null, YES),
    row('TAIL', '1000', '10', 'Печалби от чужбина, намаление', null, YES),
    row('TAIL', '1100', '11', 'Печалби от чужбина, освободени', null, YES),
    row('TAIL', '1210', '12.1', 'Данъчна печалба'),
    row('TAIL', '1220', '12.2', 'Данъчна загуба'),
    row('TAIL', '1400', '14', 'Корпоративен данък', 'чл. 20'),
    row('TAIL', '1500', '15', 'Данък след прилагане на методите за избягване на двойното данъчно облагане', null, { ...YES, zeroAnswers: true }),
    row('TAIL', '1600', '16', 'Преотстъпен данък', null, YES),
    row('TAIL', '1700', '17', 'Дължим корпоративен данък'),
    row('TAIL', '1800', '18', 'Направени авансови вноски за годината'),
    row('TAIL', '1910', '19.1', 'Данък за внасяне'),
    row('TAIL', '1920', '19.2', 'Надвнесен данък'),
    row('TAIL', '2010', '20.1', 'Надвнесен данък за възстановяване', 'чл. 128-130 ДОПК'),
    row('TAIL', '2020', '20.2', 'Надвнесен данък за прихващане', 'чл. 130а ДОПК'),
    row('TAIL', '2710', '27.1', 'Превишение по чл. 89 при месечни авансови вноски', 'чл. 89'),
    row('TAIL', '2720', '27.2', 'Превишение по чл. 89 при тримесечни авансови вноски', 'чл. 89'),
];

/** Every row the schedule holds, in the form's own order. */
export const CIT_ROWS: readonly CitRowRule[] = [...HEAD, ...INCREASES, ...DECREASES, ...TAIL];

export const CIT_ROW_OF: ReadonlyMap<string, CitRowRule> = new Map(CIT_ROWS.map((r) => [r.code, r]));

/** The codes a person may state an amount on, for a picker. */
export const CIT_STATED_ROWS: readonly CitRowRule[] = CIT_ROWS.filter((r) => r.stated !== 'NO');
