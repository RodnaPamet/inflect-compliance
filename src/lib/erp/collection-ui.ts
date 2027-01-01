/**
 * How the receivables page reads who owes what (Inflect Business P31).
 * Client-safe: types from the usecases, paths and how each value is shown.
 *
 * @module lib/erp/collection-ui
 */
import type { getErpCollection, getErpCollectionItem } from '@/app-layer/usecases/erp/collection';
import type { previewErpDueReminders, sendErpDueReminders } from '@/app-layer/usecases/erp/due-reminders';
import type { listErpLateInterestRates } from '@/app-layer/usecases/erp/late-interest-rates';
import type { getErpStatement } from '@/app-layer/usecases/erp/open-items';
import { addCalendarDays } from '@/lib/working-days';
import type { Wire } from './ledger-ui';

export type CollectionWire = Wire<Awaited<ReturnType<typeof getErpCollection>>>;
export type ReceivableWire = CollectionWire['items'][number];
export type ReceivableDetailWire = Wire<Awaited<ReturnType<typeof getErpCollectionItem>>>;
export type ReminderPreviewWire = Wire<Awaited<ReturnType<typeof previewErpDueReminders>>>;
export type ReminderTextWire = ReminderPreviewWire['reminders'][number];
export type RemindersSentWire = Wire<Awaited<ReturnType<typeof sendErpDueReminders>>>;
export type LateRatesWire = Wire<Awaited<ReturnType<typeof listErpLateInterestRates>>>;
export type StatementWire = Wire<Awaited<ReturnType<typeof getErpStatement>>>;

type Outcome = ReceivableWire['charge']['outcome'];

/** The ages an overdue item may be filtered by, the youngest first. */
export const OVERDUE_BANDS = ['DAYS_1_30', 'DAYS_31_60', 'DAYS_61_90', 'OVER_90'] as const satisfies ReadonlyArray<ReceivableWire['band']>;
export const BAND_VARIANT: Record<ReceivableWire['band'], 'neutral' | 'warning' | 'error'> = {
    DAYS_1_30: 'neutral', DAYS_31_60: 'warning', DAYS_61_90: 'error', OVER_90: 'error',
};
export const REMINDER_STATUS_VARIANT: Readonly<Record<string, 'success' | 'info' | 'neutral'>> = { SENT: 'success', QUEUED: 'info', WITHDRAWN: 'neutral' };

export const LATE_RATES_PATH = '/erp/late-interest-rates';

export function collectionPath(bookId: string, filter: { customer?: string | null; band?: string | null } = {}): string {
    const query = new URLSearchParams();
    if (filter.customer) query.set('customerId', filter.customer);
    if (filter.band) query.set('band', filter.band);
    const text = query.toString();
    return `/erp/books/${encodeURIComponent(bookId)}/collection${text ? `?${text}` : ''}`;
}
export const receivablePath = (openItemId: string) => `/erp/open-items/${encodeURIComponent(openItemId)}/collection`;
export const raiseDisputePath = (openItemId: string) => `/erp/open-items/${encodeURIComponent(openItemId)}/disputes`;
export const resolveDisputePath = (disputeId: string) => `/erp/disputes/${encodeURIComponent(disputeId)}/resolve`;
export const sendRemindersPath = (bookId: string) => `/erp/books/${encodeURIComponent(bookId)}/due-reminders`;
export const remindersPath = (bookId: string, asOfDay: string, withLateCharges: boolean) =>
    `${sendRemindersPath(bookId)}?${new URLSearchParams({ asOfDay, withLateCharges: String(withLateCharges) })}`;
export const customerStatementPath = (bookId: string, customerId: string, fromDay: string, toDay: string) =>
    `/erp/books/${encodeURIComponent(bookId)}/statements?${new URLSearchParams({ counterparty: 'CUSTOMER', counterpartyId: customerId, fromDay, toDay })}`;

/** Where a statement opens: the last three months, as a customer usually asks. */
export const statementStart = (today: string) => addCalendarDays(today, -90);

/** A half-year by its first day: `2027-01-01` is the first half of 2027. */
export function halfYearParts(fromDay: string): { half: '1' | '2'; year: string } {
    return { half: fromDay.slice(5, 7) === '07' ? '2' : '1', year: fromDay.slice(0, 4) };
}

/** A rate as the reader writes numbers: `2.90` reads 2,90% in Bulgarian. */
export function rateText(rate: string, locale: string): string {
    const n = Number(rate);
    if (!Number.isFinite(n)) return `${rate}%`;
    return new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n / 100);
}

/** The sum of two amounts given as decimal text, both in euro. */
export function sumText(a: string, b: string): string {
    return ((Math.round(Number(a) * 100) + Math.round(Number(b) * 100)) / 100).toFixed(2);
}

/** A tick names the text that was read: another text of the same item is another tick. */
export const tickOf = (r: Pick<ReminderTextWire, 'reviewHash'>) => r.reviewHash;

/** Why there is no figure, where there is none. */
export const hasNoFigure = (outcome: Outcome): outcome is Exclude<Outcome, 'CALCULATED' | 'NOT_LATE'> => outcome !== 'CALCULATED' && outcome !== 'NOT_LATE';

/** Whether a refusal is the one about a book too large to read at once. */
export const isTooLarge = (reason: string | null | undefined) => reason === 'ERP_REPORT_TOO_LARGE';
