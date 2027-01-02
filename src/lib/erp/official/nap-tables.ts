/**
 * The field tables of НАП's text files for declarations 1 and 6, copied row by
 * row from the published documents (Inflect Business P32). Pure.
 *
 * `size` is the document's own column: `=4` exactly four characters, `<=7.2`
 * at most seven with two after the point. `item` is the declaration's field.
 * `pins.ts` holds the digest of each table, so a changed row stops the export
 * until somebody compares it with a newly downloaded document.
 */
export interface TableField {
    readonly no: number;
    readonly item: string;
    readonly kind: 'TEXT' | 'NUMBER' | 'DATE';
    readonly size: string;
}

const rows = (from: number, kind: TableField['kind'], ...list: ReadonlyArray<readonly [item: string, size: string]>): TableField[] =>
    list.map(([item, size], i) => ({ no: from + i, item, kind, size }));

export const D1_TABLE: readonly TableField[] = [
    ...rows(1, 'NUMBER', ['2', '<=2'], ['3', '=4']),
    ...rows(3, 'TEXT', ['4', '=9|10|13'], ['5', '=9|10']),
    ...rows(5, 'NUMBER', ['5.1', '=1']),
    ...rows(6, 'TEXT', ['6', '<=25'], ['7', '<=2']),
    ...rows(8, 'NUMBER', ['12', '<=2'], ['14.1', '<=2'], ['15.1', '<=2'], ['14.2', '<=2'], ['15.2', '<=2'], ['14.3', '<=2'], ['15.3', '<=2'], ['14.4', '<=2'], ['15.4', '<=2'], ['14.5', '<=2'], ['15.5', '<=2']),
    ...rows(19, 'TEXT', ['16', '=4']),
    ...rows(20, 'NUMBER', ['16.1', '<=2'], ['16.2', '<=2'], ['16.3', '<=2'], ['16.4', '<=2'], ['16.5', '<=2'], ['16.А', '<=2'], ['16.7', '<=3'], ['16.8', '<=3'], ['12.1', '=1']),
    ...rows(29, 'TEXT', ['12.2', '=4']),
    ...rows(30, 'NUMBER', ['12.3', '=2']),
    ...rows(31, 'TEXT', ['13', '=4']),
    ...rows(32, 'NUMBER', ['17', '<=7.2'], ['18', '<=5.2'], ['21', '<=7.2'], ['22А', '<=5.2'], ['22Б', '<=5.2'], ['22.1А', '<=5.2'], ['22.1Б', '<=5.2'], ['22.2', '<=5.2'], ['23', '<=5.2'], ['25', '<=5.2'],
        ['26А', '<=5.2'], ['26Б', '<=5.2'], ['27', '<=7.2'], ['28', '<=5.2'], ['29', '<=9.2'], ['30', '<=5.2'], ['31', '<=9.2'], ['31.А', '<=8.2'], ['34', '<=9.2']),
    ...rows(51, 'NUMBER', ['fund', '=3'], ['1', '=1']),
    ...rows(53, 'TEXT', ['source', '=9|10|13']),
];

/** One of the form's four columns: thirteen fields each. */
const column = (from: number, place: number): TableField[] => [
    ...rows(from, 'NUMBER', ['9.month', '=2'], ['9.year', '=4']),
    ...rows(from + 2, 'DATE', ['18', 'dd/mm/yyyy']),
    ...rows(from + 3, 'NUMBER', [`7.${place}`, '=1'], [`8.${place}`, '=1'], ['10', '<=13.2'], ['11', '<=13.2'], ['12', '<=13.2'], ['13', '<=13.2'], ['14', '<=13.2'], ['15', '<=13.2'], ['16', '<=13.2'], ['17', '<=13.2']),
];

export const D6_TABLE: readonly TableField[] = [
    ...rows(1, 'TEXT', ['1', '=9|10|13'], ['2', '<=60']),
    ...rows(3, 'NUMBER', ['3', '=1']),
    ...rows(4, 'TEXT', ['4', '<=50'], ['5', '<=20'], ['6', '<=20']),
    ...column(7, 1), ...column(20, 2), ...column(33, 3), ...column(46, 4),
    ...rows(59, 'TEXT', ['source', '=9|13']),
];
export const D6_COLUMNS_A_RECORD = 4;
