/**
 * The year's facts as a form holds them (Inflect Business P19): text a person
 * can edit, and the whole statement the server takes back. A part switched
 * off is sent as not stated.
 */
import { citFigureText } from '@/lib/erp/cit/cit-ui';
import {
    CIT_DONATION_FIELDS,
    CIT_INTEREST_FIELDS,
    type CitDonations,
    type CitFacts,
    type CitInterestInputs,
} from '@/lib/erp/cit/contract';

type Text<T> = Record<keyof T, string>;

export interface FactsForm {
    activity: string;
    lossElection: string;
    advanceRegime: string;
    advancesDetermined: string;
    overpaidUse: string;
    hasDonations: boolean;
    donations: Text<CitDonations>;
    hasInterest: boolean;
    interest: Text<CitInterestInputs>;
    hasNextYear: boolean;
    nextYear: { netSales: string; forecastProfit: string; formedInYear: string; choosesQuarterly: boolean };
}

/** Equity alone may be below zero. */
export const isSignedFact = (field: keyof CitInterestInputs) => field === 'equityOpening' || field === 'equityClosing';

/** Each figure of a part as text; nothing stated starts blank, so a zero is always typed by a person. */
const texts = <K extends string>(fields: readonly K[], from: Readonly<Record<K, string>> | null) =>
    Object.fromEntries(fields.map((f) => [f, citFigureText(from?.[f])])) as Record<K, string>;

export function factsForm(facts: CitFacts | null): FactsForm {
    return {
        activity: facts?.activity ?? '',
        lossElection: facts?.lossElection ?? '',
        advanceRegime: facts?.advanceRegime ?? '',
        advancesDetermined: citFigureText(facts?.advancesDetermined),
        overpaidUse: facts?.overpaidUse ?? '',
        hasDonations: facts?.donations != null,
        donations: texts(CIT_DONATION_FIELDS, facts?.donations ?? null),
        hasInterest: facts?.interest != null,
        interest: texts(CIT_INTEREST_FIELDS, facts?.interest ?? null),
        hasNextYear: facts?.nextYear != null,
        nextYear: {
            netSales: citFigureText(facts?.nextYear?.netSales),
            forecastProfit: citFigureText(facts?.nextYear?.forecastProfit),
            formedInYear: facts?.nextYear?.formedInYear == null ? '' : String(facts.nextYear.formedInYear),
            choosesQuarterly: facts?.nextYear?.choosesQuarterly ?? false,
        },
    };
}

export function factsBody(form: FactsForm, amount: (text: string) => string) {
    const amounts = <K extends string>(from: Readonly<Record<K, string>>) => Object.fromEntries(Object.entries<string>(from).map(([key, text]) => [key, amount(text)]));
    const { nextYear } = form;
    return {
        activity: form.activity,
        lossElection: form.lossElection || null,
        advanceRegime: form.advanceRegime || null,
        advancesDetermined: form.advancesDetermined.trim() ? amount(form.advancesDetermined) : null,
        overpaidUse: form.overpaidUse || null,
        donations: form.hasDonations ? amounts(form.donations) : null,
        interest: form.hasInterest ? amounts(form.interest) : null,
        nextYear: form.hasNextYear
            ? {
                  netSales: amount(nextYear.netSales),
                  forecastProfit: amount(nextYear.forecastProfit),
                  formedInYear: nextYear.formedInYear.trim() ? Number(nextYear.formedInYear.trim()) : null,
                  choosesQuarterly: nextYear.choosesQuarterly,
              }
            : null,
    };
}
