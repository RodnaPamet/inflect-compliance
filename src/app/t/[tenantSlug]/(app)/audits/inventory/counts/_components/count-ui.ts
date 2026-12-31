'use client';

/** The addresses and words the pages of a test count share (Infleqt Audit 7b). The server answers with codes; here they become sentences. */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';

import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CountSummary, CountView } from '@/app-layer/usecases/audit-inventory-counts';
import { toMillionths } from '@/lib/audit-datasets/kinds';
import { limitWithNoErrors } from '@/lib/audit-inventory/draw';
import type { ResultsWords } from '@/lib/audit-inventory/results-words';

import { refusedBecause } from '../../../datasets/_components/dataset-ui';
import { inventoryHref, useInventoryWords } from '../../_components/inventory-ui';

export const COUNTS_PATH = '/audits/inventory/counts';
export const countsPath = (auditId: string) => `${COUNTS_PATH}?auditId=${encodeURIComponent(auditId)}`;
export const countPath = (countId: string) => `${COUNTS_PATH}/${encodeURIComponent(countId)}`;
export const resultsPath = (countId: string) => `${countPath(countId)}/results`;
export const sheetPath = (countId: string) => `${countPath(countId)}/sheet`;
export const placesPath = (datasetId: string) => `/audits/inventory/places?datasetId=${encodeURIComponent(datasetId)}`;

export const countsHref = (tenantSlug: string, auditId?: string) => `/t/${tenantSlug}/audits/inventory/counts${auditId ? `?audit=${encodeURIComponent(auditId)}` : ''}`;
export const countHref = (tenantSlug: string, countId: string, tab?: string) => `/t/${tenantSlug}/audits/inventory/counts/${encodeURIComponent(countId)}${tab ? `?tab=${tab}` : ''}`;
export const enterHref = (tenantSlug: string, countId: string, paper = false) => `/t/${tenantSlug}/audits/inventory/counts/${encodeURIComponent(countId)}/enter` + (paper ? '?from=paper' : '');
/** One line of it on the counting page, found by its code or its name. */
export const lineHref = (tenantSlug: string, countId: string, find: string) => `${enterHref(tenantSlug, countId)}?find=${encodeURIComponent(find)}`;
export const newCountHref = (tenantSlug: string, auditId?: string, listId?: string) =>
    `/t/${tenantSlug}/audits/inventory/counts/new?${new URLSearchParams({ ...(auditId ? { audit: auditId } : {}), ...(listId ? { list: listId } : {}) }).toString()}`;

/** A store room with one bar of signal leaves a request hanging for minutes. After this it is asked again, with the same key. */
export const ANSWER_MS = 20_000;

/** Today where the person is. */
export function todayHere(): string {
    const now = new Date();
    return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function useCountWords() {
    const words = useInventoryWords();
    const t = useTranslations('auditInventoryCount');
    const tInventory = words.t;
    return useMemo(() => {
        const { day } = words;
        // What was worked out has up to 6 decimals; it is read in cents. The Excel file has all of them.
        const inCents = new Intl.NumberFormat(words.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'negative' });
        const cents = (amount: string, currency: string | null) => `${inCents.format(amount as unknown as number)}${currency ? ` ${currency}` : ''}`;
        return {
            ...words,
            t,
            tInventory,
            /** What has no place says so. */
            place: (place: string) => place || t('noPlace'),
            dayAnd: (of: { countedOn: string; countMoment: 'START_OF_DAY' | 'END_OF_DAY' }) => `${day(of.countedOn)}, ${t(`moment.${of.countMoment}`)}`,
            cents,
            /** A quantity with its unit. */
            pieces: (quantity: string, unit: string | null) => `${words.decimal(quantity)}${unit ? ` ${unit}` : ''}`,
            /** What the sentences about the results are worded with. */
            said: (currency: string | null): ResultsWords => ({ t, number: words.number, cents: (amount) => cents(amount, currency), place: (place) => place || t('noPlace') }),
            name: (count: { number: number; label: string }) => t('name', { number: count.number, label: count.label }),
            /** Why a request was refused, in one sentence. The figures in it are the server's. */
            refusal: (err: unknown): string => {
                const because = refusedBecause(err);
                if (!because) return t('refused.OTHER');
                const of = because as unknown as Record<string, unknown>;
                // A number that is none is said in the words of its field.
                const key = because.reason === 'QUANTITY_INVALID' && typeof of.why === 'string' && t.has(`quantity.${of.why}`) ? `quantity.${of.why}` : `refused.${because.reason}`;
                if (!t.has(key)) return t('refused.OTHER');
                const figure = (name: string) => (typeof of[name] === 'number' ? words.number(of[name]) : '');
                return t(key, { max: figure('max'), lines: figure('lines') });
            },
        };
    }, [words, t, tInventory]);
}
export type CountWords = ReturnType<typeof useCountWords>;

/** Where a count stands, in one word. A count of a completed audit that is not finished stays so. */
export function standingOfCount({ setAside, progress }: Pick<CountSummary, 'setAside' | 'progress'>): { key: 'setAside' | 'empty' | 'counting' | 'counted'; variant: StatusBadgeVariant } {
    if (setAside) return { key: 'setAside', variant: 'neutral' };
    if (progress.all === 0) return { key: 'empty', variant: 'neutral' };
    return progress.toCount > 0 ? { key: 'counting', variant: 'info' } : { key: 'counted', variant: 'success' };
}

/** Whether a count is concluded and reviewed, in one word. */
export function standingOfConclusion(conclusion: CountSummary['conclusion']): { key: 'none' | 'outOfDate' | 'notReviewed' | 'reviewed'; variant: StatusBadgeVariant } {
    if (conclusion === null) return { key: 'none', variant: 'neutral' };
    if (conclusion.outOfDate) return { key: 'outOfDate', variant: 'warning' };
    return conclusion.reviewed === null ? { key: 'notReviewed', variant: 'info' } : { key: 'reviewed', variant: 'success' };
}

/** What a draw by value can say when no error is found, and whether that is too little for the misstatement. Null: nothing was drawn by chance. */
export function saidByDraw({ draw, list, lines }: Pick<CountView, 'draw' | 'list' | 'lines'>, { t, number, money }: CountWords): { text: string; tooLittle: string | null } | null {
    if (!draw || !list || draw.interval === null || draw.startAt === null || draw.certainty === null || draw.tolerable === null) return null;
    const [limit, count] = [limitWithNoErrors(draw.interval, draw.certainty), lines.filter(({ basis }) => basis === 'CERTAIN' || basis === 'DRAWN').length];
    const from = { units: t('draw.leftOutOf', { count: draw.populationUnits, units: number(draw.populationUnits) }), value: money(draw.populationValue ?? '0', list.currency) };
    return {
        text: t('draw.limit', { percent: draw.certainty, count, lines: number(count), limit: money(limit, list.currency), ...from }),
        tooLittle: toMillionths(limit) > toMillionths(draw.tolerable) ? t('draw.limitAbove', { amount: money(draw.tolerable, list.currency) }) : null,
    };
}

/** From the dashboard down to the list of counts. */
export function useCountCrumbs(tenantSlug: string, audit: { id: string } | undefined) {
    const ta = useTranslations('audits');
    const { t, tInventory } = useCountWords();
    return [
        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
        { label: ta('crumb.audits'), href: `/t/${tenantSlug}/audits` },
        { label: tInventory('title'), href: inventoryHref(tenantSlug, audit?.id) },
        { label: t('title'), href: countsHref(tenantSlug, audit?.id) },
    ];
}
