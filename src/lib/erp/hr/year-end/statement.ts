/**
 * The yearly statement of pay and tax under чл. 73, ал. 6 ЗДДФЛ: which people
 * a filing holds, and the file НАП reads (Inflect Business P32.3). Pure.
 *
 * A first filing holds everybody; a later one only whoever changed, whole. НАП
 * matches a correction by the employer, the person's identifier and whether
 * the employer is the main one. When one of those changed, the old entry is
 * deleted first and the new one follows in the next filing, because one file
 * never holds both about one person.
 */
import { canonicalJson } from '@/lib/canonical-json';
import { branch, leaf, xmlDocument, type XmlNode } from '@/lib/erp/official/xml';
import { DONATION_CODES, type YearFigures } from './contract';

export const STATEMENT_FILE_NAME = 'SPR73_6.xml';
/** НАП's correction codes: a first entry, a correction, a deletion. */
export type StatementCode = 0 | 1 | 8;

/** One person as the statement states them. */
export type StatementPerson = Omit<YearFigures, 'payroll' | 'donationsWithheld'> & {
    /** What of the difference really was withheld (above zero) or given back (below) by 31 January. */
    readonly movedMinor: number;
};
export interface StatementRow { readonly employeeId: string; readonly code: StatementCode; readonly stated: StatementPerson }

export const statedOf = ({ payroll: _payroll, donationsWithheld: _withheld, ...stated }: YearFigures, movedMinor: number): StatementPerson => ({ ...stated, movedMinor });
const keyOf = (p: StatementPerson) => `${p.person.identType}:${p.person.identifier}:${p.mainEmployer}`;
const same = (a: StatementPerson, b: StatementPerson) => canonicalJson(a) === canonicalJson(b);

/** НАП refuses a whole file in which one person's row 19 is larger than their row 18, or goes the other way. */
export const movedFits = (p: Pick<StatementPerson, 'settled' | 'movedMinor'>): boolean => {
    const owed = p.settled?.differenceMinor ?? 0;
    return p.movedMinor >= Math.min(0, owed) && p.movedMinor <= Math.max(0, owed);
};

/** What НАП holds now, out of the filings it accepted, oldest first. */
export function acceptedPeople(filings: ReadonlyArray<readonly StatementRow[]>): Map<string, StatementPerson> {
    const held = new Map<string, StatementPerson>();
    for (const row of filings.flat()) {
        if (row.code === 8) held.delete(row.employeeId);
        else held.set(row.employeeId, row.stated);
    }
    return held;
}

/** What has to be filed so that НАП holds `wanted`. */
export function planStatement(wanted: ReadonlyMap<string, StatementPerson>, held: ReadonlyMap<string, StatementPerson>): StatementRow[] {
    const rows: StatementRow[] = [];
    for (const [employeeId, stated] of wanted) {
        const before = held.get(employeeId);
        if (before === undefined) rows.push({ employeeId, code: 0, stated });
        else if (keyOf(before) !== keyOf(stated)) rows.push({ employeeId, code: 8, stated: before });
        else if (!same(before, stated)) rows.push({ employeeId, code: 1, stated });
    }
    for (const [employeeId, stated] of held) if (!wanted.has(employeeId)) rows.push({ employeeId, code: 8, stated });
    return rows.sort((a, b) => (a.employeeId < b.employeeId ? -1 : 1));
}

/** Sums of everybody stated, held against payroll's own totals. */
export function statementTotals(people: Iterable<StatementPerson>) {
    const t = { incomeMinor: 0, contributionsMinor: 0, taxMinor: 0, untaxedMinor: 0 };
    for (const p of people) {
        const own = p.incomes[0];
        t.incomeMinor += own.taxableMinor;
        t.contributionsMinor += own.contributionsMinor;
        t.taxMinor += own.taxMinor;
        t.untaxedMinor += p.untaxed.reduce((n, u) => n + u.amountMinor, 0);
    }
    return t;
}

// ─── The file ────────────────────────────────────────────────────────────

export interface StatementFiler {
    readonly employerId: string;
    readonly name: string;
    readonly phone: string | null;
    readonly email: string | null;
    readonly representative: string | null;
}

const money = (minor: number) => (minor / 100).toFixed(2);
const some = (name: string, minor: number): XmlNode[] => (minor === 0 ? [] : [leaf(name, money(minor))]);
const text = (name: string, value: string | null): XmlNode[] => (value ? [leaf(name, value)] : []);

/** The tax withheld for the year in all. */
export const taxWithheld = (p: Pick<StatementPerson, 'withheldMinor' | 'movedMinor'>): number => p.withheldMinor + p.movedMinor;

function personNode({ code, stated: p }: StatementRow, filer: StatementFiler): XmlNode {
    const head: XmlNode[] = [
        leaf('correctioncode', code), leaf('firstname', p.person.firstName), ...text('secondname', p.person.middleName), leaf('thirdname', p.person.familyName),
        leaf('identtype', p.person.identType), leaf('ident', p.person.identifier), leaf('ismainemployer', p.mainEmployer ? 1 : 0),
    ];
    // A deletion states only whose entry goes.
    if (code === 8) return branch('rowsenum', head);
    const incomes = [
        ...p.incomes.map((i) => branch('rowsenum', [
            leaf('incomecode', '101'), leaf('employereik', i.employerId), leaf('employername', i.name), leaf('income', money(i.taxableMinor)), leaf('healthinsbg', money(i.contributionsMinor)),
            ...some('healthinsforeign', i.abroadMinor), leaf('advancetax', money(i.taxMinor)),
            ...some('taxreductiondisabled', i.capacityMinor), ...some('taxreductionins', i.insuranceMinor), ...some('taxreductionhealthins', i.lifeHealthMinor),
        ])),
        ...p.untaxed.map((u) => branch('rowsenum', [leaf('incomecode', u.code), leaf('employereik', filer.employerId), leaf('employername', filer.name), leaf('income', money(u.amountMinor))])),
    ];
    const s = p.settled;
    const done = p.movedMinor;
    // An employer who is not the main one states only the children's reliefs it used in advance.
    const children = s ? s.reliefs : p.monthly;
    const childNodes = [...some('taxreductionchildren', children.children), ...some('taxreductionchildrendisab', children.disabledChildren)];
    const settled: XmlNode[] = s === null ? childNodes : [
        leaf('taxbase', money(s.baseMinor)), ...some('taxreductiondisabled', s.reliefs.capacity), ...some('taxreductionins', s.reliefs.insurance), ...some('taxreductionhealthins', s.reliefs.lifeHealth),
        ...some('taxreductionretire', s.reliefs.retirement), ...DONATION_CODES.flatMap((d) => some(`taxreductiondonation${d}`, s.donations[d])), ...childNodes,
        leaf('taxbase491', money(s.reducedBaseMinor)), leaf('tax', money(s.taxMinor)), leaf('diff18', money(s.differenceMinor)),
        ...some('sum19deducted', Math.max(0, done)), ...some('sum19refund', Math.max(0, -done)),
    ];
    return branch('rowsenum', [
        ...head,
        branch('incomedata', [
            branch('incomerows', incomes), ...(s ? [leaf('taxbase251', money(s.baseMinor))] : []), ...(settled.length > 0 ? [branch('taxbase49', settled)] : []), leaf('sumtaxdeducted', money(taxWithheld(p))),
        ]),
    ]);
}

export function writeYearStatement(taxYear: number, filer: StatementFiler, rows: readonly StatementRow[]): string {
    return xmlDocument(branch('dec736', [
        leaf('year', taxYear),
        branch('part1', [leaf('eik', filer.employerId), leaf('name', filer.name), ...text('phone', filer.phone), ...text('mail', filer.email), ...text('reprname', filer.representative)]),
        branch('part2', rows.map((r) => personNode(r, filer))),
    ]), 'windows-1251');
}
