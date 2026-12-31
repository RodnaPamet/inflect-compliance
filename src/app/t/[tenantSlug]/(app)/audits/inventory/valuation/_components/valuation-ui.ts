'use client';

/** The addresses and words the pages of a valuation share (Infleqt Audit 7c). The server answers with codes; here they become sentences. */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';

import type { RunSummary } from '@/app-layer/usecases/audit-inventory-runs';
import { warningSaid } from '@/lib/audit-datasets/warning-words';
import { VALUATION_FOUND, foundOf, type FoundOutcome, type ValuationFigures, type ValuationOutcome } from '@/lib/audit-inventory/valuation';
import { itemsSaid, sizeSaid, type ValuationTexts } from '@/lib/audit-inventory/valuation-words';

import { refusedBecause } from '../../../datasets/_components/dataset-ui';
import { useCountWords } from '../../counts/_components/count-ui';
import { inventoryHref } from '../../_components/inventory-ui';

export const RUNS_PATH = '/audits/inventory/runs';
export const valuationsPath = (auditId: string) => `${RUNS_PATH}?${new URLSearchParams({ auditId, procedure: 'VALUATION' }).toString()}`;
export const runPath = (runId: string) => `${RUNS_PATH}/${encodeURIComponent(runId)}`;
/** Which of an outcome's items are shown: all of them, or those with a decision or without one. */
export const WHICH = ['ALL', 'no', 'yes'] as const;
export type Which = (typeof WHICH)[number];
export const itemsOfPath = (runId: string, outcome: string, which: Which = 'ALL', after?: string) => `${runPath(runId)}/results?${new URLSearchParams({ outcome, ...(which === 'ALL' ? {} : { decided: which }), ...(after ? { after } : {}) }).toString()}`;

export const valuationsHref = (tenantSlug: string, auditId?: string) => `/t/${tenantSlug}/audits/inventory/valuation${auditId ? `?audit=${encodeURIComponent(auditId)}` : ''}`;
export const newValuationHref = (tenantSlug: string, auditId?: string, listId?: string) =>
    `/t/${tenantSlug}/audits/inventory/valuation/new?${new URLSearchParams({ ...(auditId ? { audit: auditId } : {}), ...(listId ? { list: listId } : {}) }).toString()}`;
/** With `at`, the item opens beside the result. */
export const valuationHref = (tenantSlug: string, runId: string, at?: { outcome: ValuationOutcome; rank: number }) =>
    `/t/${tenantSlug}/audits/inventory/valuation/${encodeURIComponent(runId)}${at ? `?${new URLSearchParams({ show: at.outcome, item: String(at.rank) }).toString()}` : ''}`;

export function useValuationWords() {
    const words = useCountWords();
    const t = useTranslations('auditInventoryValuation');
    const tCount = words.t;
    return useMemo(() => {
        const { number, cents, decimal } = words;
        /** What the sentences about a valuation are worded with, in the currency of its list. */
        const said = (currency: string | null): ValuationTexts => ({ t, number, decimal, cents: (amount) => cents(amount, currency) });
        return {
            ...words,
            t,
            /** What the pages of a test count say of a decision and a conclusion is said here too. */
            tCount,
            said,
            name: ({ number: of }: { number: number }) => t('name', { number: of }),
            /** How large a difference is: in cents and without a sign. What something is carried at keeps its sign, and is `cents`. */
            amount: (amount: string, currency: string | null) => sizeSaid(amount, said(currency)),
            items: (count: number) => itemsSaid(count, said(null)),
            /** What the import said of a file this was made from. */
            fileWarning: (warning: string, kind: string) => warningSaid(warning, { t: words.tData, field: (field) => words.field(field, kind) }),
            group: (group: string | null) => group ?? t('noGroup'),
            /** Why a request was refused, in one sentence. The figures in it are the server's. */
            refusal: (err: unknown): string => {
                const because = refusedBecause(err) as (Record<string, unknown> & { reason: string }) | null;
                const reason = because?.reason === 'RUNS_MAX' ? `RUNS_MAX_${String(because.of)}` : because?.reason === 'CURRENCIES_DIFFER' && !(because.list && because.beside) ? 'CURRENCY_UNKNOWN' : because?.reason;
                if (!because || !t.has(`refused.${reason}`)) return t((err as { status?: number } | null)?.status === 404 ? 'refused.NOT_FOUND' : 'refused.OTHER');
                return t(`refused.${reason}`, { max: typeof because.max === 'number' ? number(because.max) : '', list: String(because.list ?? ''), beside: String(because.beside ?? '') });
            },
        };
    }, [words, t, tCount]);
}
export type ValuationWords = ReturnType<typeof useValuationWords>;

export const foundByOutcome = (figures: ValuationFigures) => Object.fromEntries(VALUATION_FOUND.map((outcome) => [outcome, foundOf(figures, outcome)])) as Record<FoundOutcome, ReturnType<typeof foundOf>>;

/** How far those are that were not set aside, as the list has them. */
export function toConcludeOf(runs: ReadonlyArray<Pick<RunSummary, 'setAside' | 'conclusion'>>) {
    const its = runs.filter(({ setAside }) => setAside === null).map(({ conclusion }) => conclusion);
    const given = its.filter((conclusion) => conclusion !== null);
    const standing = given.filter(({ outOfDate }) => !outOfDate);
    return { all: its.length, withoutConclusion: its.length - given.length, conclusionOutOfDate: given.length - standing.length, notReviewed: standing.filter(({ reviewed }) => reviewed === null).length };
}

/** From the dashboard down to the list of valuations. */
export function useValuationCrumbs(tenantSlug: string, audit: { id: string } | undefined) {
    const ta = useTranslations('audits');
    const { t, tInventory } = useValuationWords();
    return [
        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
        { label: ta('crumb.audits'), href: `/t/${tenantSlug}/audits` },
        { label: tInventory('title'), href: inventoryHref(tenantSlug, audit?.id) },
        { label: t('title'), href: valuationsHref(tenantSlug, audit?.id) },
    ];
}
