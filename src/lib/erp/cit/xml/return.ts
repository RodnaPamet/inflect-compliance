/**
 * A year's corporate tax return in НАП's own file layout (Inflect Business
 * P35.2). Pure: every figure comes from the frozen computation and every name
 * from the company's saved details.
 *
 * НАП publishes a layout for one form year at a time. A year whose own is not
 * out yet is written in the last published one as a rehearsal: it says so in
 * the file and in its name, and the packet refuses to hand it off.
 */
import { minorAsText } from '../../ledger';
import type { CitActivityReport, CitComputation, CitFacts } from '../contract';
import type { CitExpenseKind } from '../expense-tax';
import type { CitProfile } from '../profile';
import type { CitRuleset } from '../ruleset';
import { DEC92_2025 } from './schema-2025.generated';
import type { Dec92Node } from './xsd-tree';
import { writeDec92, type Dec92Problem, type Dec92Values } from './writer';

const LAYOUTS: Readonly<Record<number, readonly Dec92Node[]>> = { 2025: DEC92_2025 };

/** The parts of the form a person types on the portal: nothing in ERP answers them. */
export const CIT_XML_BY_HAND = ['PART_VI', 'PART_VII', 'PART_IX', 'PART_X'] as const;

const money = (minor: string | bigint): string => minorAsText(BigInt(minor));
/** `31.03.2027` from a day, the way the form writes one. */
const bgDay = (day: string): string => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
const groupOf = (layout: readonly Dec92Node[], ...path: string[]): readonly Dec92Node[] =>
    path.reduce<readonly Dec92Node[]>((nodes, name) => nodes.find((n) => n.name === name)?.children ?? [], layout);

export interface CitReturnInput {
    readonly ruleset: CitRuleset;
    readonly taxpayerId: string;
    readonly profile: CitProfile;
    readonly facts: CitFacts;
    readonly computation: CitComputation;
    readonly activityReport: CitActivityReport | null;
    /** The one correction after the deadline (чл. 75, ал. 3). */
    readonly statutoryCorrection: boolean;
}

export interface CitReturnFile { readonly xml: string; readonly layoutYear: number; readonly rehearsal: boolean; readonly problems: readonly Dec92Problem[] }

/** What kind of advances the year had and how much they came to (row 26). */
function advancesOf(facts: CitFacts, paidMinor: string): Dec92Values {
    const amount = money(facts.advancesDetermined ?? paidMinor);
    switch (facts.advanceRegime) {
        case 'MONTHLY': return { isindex2610: true, index2610: amount };
        case 'QUARTERLY': return { isindex2620: true, index2620: amount };
        case 'NONE': return { isindex2650: true };
        case null: return {};
    }
}

const EXPENSE_ROW: Readonly<Record<CitExpenseKind, 'index1' | 'index2' | 'index3'>> = { REPRESENTATION: 'index1', SOCIAL_IN_KIND: 'index2', PRIVATE_USE: 'index3' };

/** Overpaid tax: back to an account, or set off against what falls due. */
function overpaidOf(input: CitReturnInput, overpaidMinor: bigint): Dec92Values {
    if (overpaidMinor <= BigInt(0) || input.facts.overpaidUse === null) return {};
    if (input.facts.overpaidUse === 'OFFSET') {
        // The form asks this one sum in euro, also in a year kept in leva.
        const euro = input.ruleset.currency === 'BGN' ? (overpaidMinor * BigInt(200_000) + BigInt(195_583)) / BigInt(391_166) : overpaidMinor;
        return { isindex2020: true, index2021: money(euro) };
    }
    const { refund } = input.profile;
    return { isindex2010: true, ...(refund ? { bulstat: input.taxpayerId, bankname: refund.bankName, bankiban: refund.iban, banbic: refund.bic } : {}) };
}

export function citReturnXml(input: CitReturnInput): CitReturnFile {
    const { ruleset, profile: p, facts, computation: c } = input;
    const layoutYear = ruleset.form.xmlLayoutOf;
    const layout = LAYOUTS[layoutYear];
    const rehearsal = layoutYear !== ruleset.taxYear || !ruleset.form.published;
    const amounts = (group: readonly Dec92Node[]): Dec92Values => {
        const held = new Set(group.filter((n) => n.text === 'money').map((n) => n.name));
        return Object.fromEntries(c.rows.filter((r) => r.amountMinor !== '0' && held.has(`index${r.code}`)).map((r) => [`index${r.code}`, money(r.amountMinor)]));
    };
    const annex = (form: string) => c.findings.some((f) => f.code === 'CIT_ANNEX_NEEDED' && f.subject === form);
    const taxes = c.expenseTaxes?.lines ?? [];
    const kind = (k: CitProfile['entityKind']) => p.entityKind === k;
    const values: Dec92Values = {
        part13: {
            part1: {
                decyear: String(ruleset.taxYear), iscalyear: true, istax: taxes.length > 0 ? true : undefined, isterminate75: input.statutoryCorrection ? true : undefined,
            },
            part2: {
                bulstat: input.taxpayerId, regfullname: p.companyName, isnofin: kind('NON_FINANCIAL'), isfin: kind('FINANCIAL'), isinsurer: kind('INSURER'), isassoc: kind('PARTNERSHIP'), isjuridical: kind('NON_PROFIT'),
                officeaddress: {
                    country: 'България', region: p.address.region ?? undefined, municipality: p.address.municipality ?? undefined, city: p.address.city, localaddress: p.address.street,
                    postcode: p.address.postalCode ?? undefined,
                },
                pjurpersons: { rowenum: p.representatives.map((r) => ({ name: r.name, egn: r.personalNumber })) },
                ...(p.accountant.kind === 'PERSON'
                    ? { acountantperson: { isperson: true, name: p.accountant.name, egn: p.accountant.personalNumber, isworking: p.accountant.tie === 'EMPLOYED', isobligational: p.accountant.tie === 'CONTRACT' } }
                    : { acountantfirm: { isfirm: true, name: p.accountant.name, bulstat: p.accountant.companyNumber } }),
            },
            part3: {
                baseactcode: String(Number(p.activityCode)), baseactname: p.activityName, isforeignplace: p.hasPlaceAbroad, isforeignincome: p.hasIncomeAbroad, isedict1891: false, isedict189b: false,
            },
        },
        part4: {
            issetapp1: annex('1011'), issetapp2: annex('1012'), issetapp3: annex('1013'), issetfinacount: input.activityReport !== null,
            ...(input.activityReport ? { finnum: `${input.activityReport.incomingNumber}/${bgDay(input.activityReport.filedOn)}` } : { isnoobligation: true }),
        },
        part5: {
            result: amounts(groupOf(layout, 'part5', 'result')),
            reform: {
                ...amounts(groupOf(layout, 'part5', 'reform')), index1300: money(BigInt(ruleset.rateBp)), ...overpaidOf(input, -BigInt(c.balanceMinor)), ...advancesOf(facts, c.advancesMinor),
            },
        },
        part8: taxes.length === 0 ? undefined : Object.fromEntries(taxes.map((l) => [EXPENSE_ROW[l.kind], { taxbase: money(l.baseMinor), tax: money(l.taxMinor) }])),
    };
    const notice = rehearsal
        ? `РЕПЕТИЦИЯ: данни за ${ruleset.taxYear} г. в структурата на НАП за ${layoutYear} г. Не се подава. / REHEARSAL: not for filing.`
        : `Изготвено в Inflect за ${ruleset.taxYear} г. по структурата на НАП за ${layoutYear} г.`;
    return { ...writeDec92(layout, values, notice), layoutYear, rehearsal };
}
