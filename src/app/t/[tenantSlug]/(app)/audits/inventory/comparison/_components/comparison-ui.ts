'use client';

/** The addresses and words the pages of a count on another day share (Infleqt Audit 7e). The server answers with codes; here they become sentences. */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';

import type { ComparisonOutcome } from '@/lib/audit-inventory/count-comparison';

import { refusedBecause } from '../../../datasets/_components/dataset-ui';
import { useCountWords } from '../../counts/_components/count-ui';
import { inventoryHref } from '../../_components/inventory-ui';
import { RUNS_PATH } from '../../valuation/_components/valuation-ui';

export const comparisonsPath = (auditId: string) => `${RUNS_PATH}?${new URLSearchParams({ auditId, procedure: 'COUNT_COMPARISON' }).toString()}`;

export const comparisonsHref = (tenantSlug: string, auditId?: string) => `/t/${tenantSlug}/audits/inventory/comparison${auditId ? `?audit=${encodeURIComponent(auditId)}` : ''}`;
export const newComparisonHref = (tenantSlug: string, auditId?: string, countId?: string) =>
    `/t/${tenantSlug}/audits/inventory/comparison/new?${new URLSearchParams({ ...(auditId ? { audit: auditId } : {}), ...(countId ? { count: countId } : {}) }).toString()}`;
/** With `at`, the line opens beside the result. */
export const comparisonHref = (tenantSlug: string, runId: string, at?: { outcome: ComparisonOutcome; rank: number }) =>
    `/t/${tenantSlug}/audits/inventory/comparison/${encodeURIComponent(runId)}${at ? `?${new URLSearchParams({ show: at.outcome, item: String(at.rank) }).toString()}` : ''}`;

export function useComparisonWords() {
    const words = useCountWords();
    const t = useTranslations('auditInventoryComparison');
    const tCount = words.t;
    return useMemo(
        () => ({
            ...words,
            t,
            /** What the pages of a test count say of a decision and a conclusion is said here too. */
            tCount,
            name: ({ number: of }: { number: number }) => t('name', { number: of }),
            countName: (count: { number: number; label: string }) => t('countName', { number: count.number, label: count.label }),
            lines: (count: number) => t('lines.count', { count, lines: words.number(count) }),
            /** A movement type as the client's file has it, or that it has none. */
            type: (type: string | null) => type ?? t('form.noType'),
            /** A quantity that came in or went out, or a difference: with its sign, and its unit. */
            signed: (quantity: string, unit: string | null) => `${quantity.startsWith('-') ? `−${words.decimal(quantity.slice(1))}` : quantity === '0' ? '0' : `+${words.decimal(quantity)}`}${unit ? ` ${unit}` : ''}`,
            /** Why a request was refused, in one sentence. The figures and days in it are the server's. */
            refusal: (err: unknown): string => {
                const because = refusedBecause(err) as (Record<string, unknown> & { reason: string }) | null;
                const reason = because?.reason === 'RUNS_MAX' ? `RUNS_MAX_${String(because.of)}` : because?.reason;
                if (!because || !t.has(`refused.${reason}`)) return t((err as { status?: number } | null)?.status === 404 ? 'refused.NOT_FOUND' : 'refused.OTHER');
                const dayOf = (name: string) => (typeof because[name] === 'string' ? words.day(because[name] as string) : '');
                const count = (name: string) => (typeof because[name] === 'number' ? words.number(because[name] as number) : '');
                return t(`refused.${reason}`, { max: count('max'), from: dayOf('from'), to: dayOf('to'), day: dayOf('day'), lines: count('lines'), of: count('of') });
            },
        }),
        [words, t, tCount],
    );
}
export type ComparisonWords = ReturnType<typeof useComparisonWords>;

/** From the dashboard down to the list of comparisons. */
export function useComparisonCrumbs(tenantSlug: string, audit: { id: string } | undefined) {
    const ta = useTranslations('audits');
    const { t, tInventory } = useComparisonWords();
    return [
        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
        { label: ta('crumb.audits'), href: `/t/${tenantSlug}/audits` },
        { label: tInventory('title'), href: inventoryHref(tenantSlug, audit?.id) },
        { label: t('title'), href: comparisonsHref(tenantSlug, audit?.id) },
    ];
}

/** Which answer of the form a refusal is about, from what the server says it was about. */
export type ComparisonAnswer = 'count' | 'list' | 'files';
export function comparisonAnswersOf(because: Record<string, unknown>): ComparisonAnswer[] {
    switch (because.side) {
        case 'COUNT':
            return ['count'];
        case 'LIST':
            return ['list'];
        case 'MOVEMENTS':
            return ['files'];
        default:
            return [];
    }
}
