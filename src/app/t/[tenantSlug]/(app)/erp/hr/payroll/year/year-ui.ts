/** What the year-end screens share (Inflect Business P32.3): paths, badges, the years on offer, and what a refusal names. Pure. */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { YearPersonRow, YearPersonState, YearStatementRow } from '@/app-layer/usecases/erp/hr/year-end/views';
import { STATEMENT_BLOCKERS, YEAR_BLOCKERS, YEAR_RELIEFS, type StatementBlocker, type YearBlocker, type YearRecordStatus } from '@/lib/erp/hr/year-end/contract';

export const YEAR_PATH = '/erp/hr/year-end';
export const settlementPath = (id: string): string => `${YEAR_PATH}/settlements/${id}`;
export const statementPath = (id: string): string => `${YEAR_PATH}/statements/${id}`;
export const yearQuery = (bookId: string, taxYear: number): string => new URLSearchParams({ bookId, taxYear: String(taxYear) }).toString();

/** The first year whose payroll Inflect may hold. */
const FIRST_YEAR = 2026;
/** This year and the ones before it, newest first. */
export const yearsOffered = (today: string): number[] => {
    const last = Math.max(FIRST_YEAR, Number(today.slice(0, 4)));
    return Array.from({ length: last - FIRST_YEAR + 1 }, (_, i) => last - i);
};
/** The year that is over is the one to settle. */
export const yearToSettle = (today: string): number => Math.max(FIRST_YEAR, Number(today.slice(0, 4)) - 1);

export const PERSON_STATE_VARIANT: Readonly<Record<YearPersonState, StatusBadgeVariant>> = { NOT_PREPARED: 'neutral', PREPARED: 'warning', APPROVED: 'success', OUTDATED: 'error' };
export const YEAR_STATUS_VARIANT: Readonly<Record<YearRecordStatus, StatusBadgeVariant>> = { PREPARED: 'warning', APPROVED: 'success', DISCARDED: 'neutral' };
export const RESULT_VARIANT: Readonly<Record<NonNullable<YearStatementRow['result']>, StatusBadgeVariant>> = { ACCEPTED: 'success', REFUSED: 'error' };

/** The sentence for an amount that is withheld above zero and given back below it. */
export const differenceKey = (minor: number): 'none' | 'withhold' | 'giveBack' => (minor === 0 ? 'none' : minor > 0 ? 'withhold' : 'giveBack');
/** Somebody still has to say what became of the money. */
export const waitsForMoney = (p: YearPersonRow): boolean => p.state === 'APPROVED' && p.movedMinor === null;

const listIn = (details: Readonly<Record<string, unknown>> | null, key: string): Array<Record<string, unknown>> => {
    const raw = details?.[key];
    return Array.isArray(raw) ? raw.filter((x): x is Record<string, unknown> => x !== null && typeof x === 'object') : [];
};
const ABOUT = [...YEAR_RELIEFS, 'debts'] as const;
export interface ShownBlocker { readonly code: YearBlocker; readonly about: (typeof ABOUT)[number] | null }
/** What keeps a year open, read defensively: it is an answer off the wire. */
export const blockersIn = (details: Readonly<Record<string, unknown>> | null): ShownBlocker[] =>
    listIn(details, 'findings').flatMap((f) => {
        const code = YEAR_BLOCKERS.find((c) => c === f.code);
        return code === undefined || f.severity !== 'BLOCKER' ? [] : [{ code, about: ABOUT.find((a) => a === f.about) ?? null }];
    });
export interface ShownGap { readonly code: StatementBlocker; readonly employeeId: string; readonly name: string | null }
/** The people a statement waits for. */
export const gapsIn = (details: Readonly<Record<string, unknown>> | null): ShownGap[] =>
    listIn(details, 'gaps').flatMap((g) => {
        const code = STATEMENT_BLOCKERS.find((c) => c === g.code);
        return code === undefined || typeof g.employeeId !== 'string' ? [] : [{ code, employeeId: g.employeeId, name: typeof g.name === 'string' ? g.name : null }];
    });
