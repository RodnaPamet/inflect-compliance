/**
 * What the rendered tests of the payroll screens stand on (Inflect Business
 * P23): the API and the plain controls of the other ERP HR tests, messages in
 * either language, and made-up pay runs whose figures come from the real
 * calculation.
 */
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';
import type { PayRunPerson, PayRunSummary, PayRunView } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import type { SpecialistPayslip } from '@/app-layer/usecases/erp/hr/payroll/payslips';
import type { PayslipFigures, PayrollInput } from '@/lib/erp/payroll/types';
import { runLiabilities } from '@/lib/erp/payroll/posting';
import { sumPayAmounts } from '@/lib/erp/payroll/delta';
import { figuresOf, july, PROFILE, PROFILE_2027 } from '../unit/erp/payroll/fixtures';
import { navigationDouble, swrDouble } from './erp-hr-time-doubles';

type Values = Record<string, unknown>;
type Translate = (key: string, values?: Values) => string;

/** The language the next screen is drawn in. */
export const language = { now: 'en' as 'en' | 'bg' };

const known = new Map<string, Translate>();
function translator(namespace: string): Translate {
    const lang = language.now;
    const id = `${lang}:${namespace}`;
    const found = known.get(id);
    if (found) return found;
    const t: Translate = (key, values = {}) => {
        const message = `${namespace}.${key}`
            .split('.')
            .reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Values)[part] : undefined), lang === 'bg' ? bg : en);
        if (typeof message !== 'string') throw new Error(`no ${lang} message ${namespace}.${key}`);
        return message
            .replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_, name: string, one: string, other: string) => {
                if (typeof values[name] !== 'number') throw new Error(`${key} needs the number ${name}`);
                return (values[name] === 1 ? one : other).replace('#', String(values[name]));
            })
            .replace(/\{(\w+)\}/g, (_, name: string) => {
                // As the real library: a sentence with a gap in it is an error, not text.
                if (values[name] === undefined) throw new Error(`${key} needs ${name}`);
                return String(values[name]);
            });
    };
    known.set(id, t);
    return t;
}

export const payrollIntlDouble = { useLocale: () => language.now, useTranslations: translator };

/** Paths that answer with an error, over the stored answers of the shared API double. */
export const failing = new Map<string, Error>();
export const swrOrErrorDouble = {
    useTenantSWR: (path: string | null) => {
        const answer = swrDouble.useTenantSWR(path);
        const error = path ? failing.get(path) : undefined;
        return error ? { ...answer, data: undefined, error, isLoading: false } : answer;
    },
};

/** Where a screen sent the person. */
export const pushed: string[] = [];
const router = { ...navigationDouble.useRouter(), push: (to: string) => void pushed.push(to) };
export const recordedNavigationDouble = { ...navigationDouble, useRouter: () => router };

/** An amount as English text shows it. */
export const eur = (minor: number): string => new Intl.NumberFormat('en', { style: 'currency', currency: 'EUR' }).format(minor / 100);

const NOW = '2026-07-31T09:00:00.000Z';

export function summaryOf(over: Partial<PayRunSummary> = {}): PayRunSummary {
    return {
        id: 'run-1',
        bookId: 'b-1',
        runNumber: 7,
        periodCode: '2026-07',
        runKind: 'REGULAR',
        sequence: 0,
        originalRunId: null,
        status: 'SUBMITTED',
        version: 2,
        accrualOn: '2026-07-31',
        paymentOn: '2026-08-05',
        withholdingOn: '2026-08-05',
        preparedByName: 'Petya Ivanova',
        preparedAt: NOW,
        submittedByName: 'Petya Ivanova',
        submittedAt: NOW,
        decidedByName: null,
        decidedAt: null,
        discardCode: null,
        posted: false,
        ...over,
    };
}

export function personOf(at: number, name: string, figures: PayslipFigures | null, over: Partial<PayRunPerson> = {}): PayRunPerson {
    return {
        employmentId: `e-${at}`,
        employmentNumber: `HR-000${at}`,
        name,
        isolation: figures ? null : 'PAY_TERMS_MISSING',
        totals: figures?.totals ?? null,
        notices: figures?.notices ?? [],
        ...over,
    };
}

export const NOTHING_OFFERED: PayRunView['can'] = {
    submit: false, discard: false, approve: false, post: false, correct: false, completeInstructions: false, withdrawInstruction: false,
};

/** Two people calculated from a full July and one left out for want of insurance details. */
export function runOf(over: Partial<PayRunView> = {}): PayRunView {
    const figures = [figuresOf(july()), figuresOf(july({ employmentId: 'e2' }))];
    const sums = sumPayAmounts(figures);
    return {
        ...summaryOf(),
        book: { code: 'BG01', name: 'Synthetic Books' },
        rulesetCode: 'BG-2026-H1',
        rulesetHash: 'r'.repeat(64),
        timeRevision: 1,
        timeCurrent: true,
        inputsHash: 'i'.repeat(64),
        resultsHash: 'a'.repeat(64),
        note: null,
        specialistNote: null,
        peopleCount: 3,
        isolatedCount: 1,
        totals: sums.totals,
        funds: sums.funds,
        liabilities: runLiabilities(sums).map((l) => ({ ...l, dueOn: '2026-08-25', possiblyUntil: null })),
        reconciled: true,
        checks: [{ code: 'RUN_TOTALS', ok: true, differenceMinor: 0, employmentIds: [] }],
        people: [personOf(1, 'Mila Georgieva', figures[0]), personOf(2, 'Ivan Petrov', figures[1]), personOf(3, 'Elena Dimova', null)],
        missingBankDetails: [],
        recoveries: [],
        journalId: null,
        approverIsPaid: false,
        approverEnteredPay: false,
        isolatedAcknowledged: null,
        smallGroupAcknowledged: null,
        needs: { acknowledgeIsolated: true, acknowledgeSmallGroup: false },
        approveBlockedBecause: null,
        sourceChanged: [],
        laterMonthsToReview: [],
        can: { ...NOTHING_OFFERED, approve: true },
        ...over,
    };
}

export function slipOf(input: PayrollInput, over: Partial<SpecialistPayslip> = {}): SpecialistPayslip {
    const figures = figuresOf(input, input.engine !== 'payroll-engine/1' ? PROFILE_2027 : PROFILE);
    return {
        id: 'slip-1',
        runId: 'run-1',
        runNumber: 7,
        periodCode: input.periodCode,
        runKind: 'REGULAR',
        paymentOn: '2026-08-05',
        lines: figures.lines,
        totals: figures.totals,
        funds: figures.funds,
        correction: null,
        netChangeMinor: figures.totals.netPayMinor,
        runStatus: 'SUBMITTED',
        employmentId: 'e-1',
        employmentNumber: 'HR-0001',
        name: 'Mila Georgieva',
        isolation: null,
        notices: figures.notices,
        input,
        medicalWithheld: false,
        lastMonth: { periodCode: '2026-06', now: figures.totals, previous: null, lines: [] },
        ...over,
    };
}
