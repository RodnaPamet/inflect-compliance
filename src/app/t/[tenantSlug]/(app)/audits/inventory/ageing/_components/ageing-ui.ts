'use client';

/** The addresses and words the pages of an ageing share (Infleqt Audit 7d). The server answers with codes; here they become sentences. */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';

import type { AgeingRunSummary } from '@/app-layer/usecases/audit-inventory-ageing';
import type { AgeingOutcome } from '@/lib/audit-inventory/ageing';

import { refusedBecause } from '../../../datasets/_components/dataset-ui';
import { useCountWords } from '../../counts/_components/count-ui';
import { inventoryHref } from '../../_components/inventory-ui';
import { RUNS_PATH } from '../../valuation/_components/valuation-ui';

export const ageingsPath = (auditId: string) => `${RUNS_PATH}?${new URLSearchParams({ auditId, procedure: 'AGEING' }).toString()}`;

export const ageingsHref = (tenantSlug: string, auditId?: string) => `/t/${tenantSlug}/audits/inventory/ageing${auditId ? `?audit=${encodeURIComponent(auditId)}` : ''}`;
export const newAgeingHref = (tenantSlug: string, auditId?: string, listId?: string) =>
    `/t/${tenantSlug}/audits/inventory/ageing/new?${new URLSearchParams({ ...(auditId ? { audit: auditId } : {}), ...(listId ? { list: listId } : {}) }).toString()}`;
/** With `at`, the item opens beside the result. */
export const ageingHref = (tenantSlug: string, runId: string, at?: { outcome: AgeingOutcome; rank: number }) =>
    `/t/${tenantSlug}/audits/inventory/ageing/${encodeURIComponent(runId)}${at ? `?${new URLSearchParams({ show: at.outcome, item: String(at.rank) }).toString()}` : ''}`;

export function useAgeingWords() {
    const words = useCountWords();
    const t = useTranslations('auditInventoryAgeing');
    const tCount = words.t;
    return useMemo(
        () => ({
            ...words,
            t,
            /** What the pages of a test count say of a decision and a conclusion is said here too. */
            tCount,
            name: ({ number: of }: { number: number }) => t('name', { number: of }),
            items: (count: number) => t('items', { count, items: words.number(count) }),
            days: (count: number, atLeast = false) => t(atLeast ? 'daysAtLeast' : 'days', { count, days: words.number(count) }),
            group: (group: string | null) => group ?? t('noGroup'),
            /** A movement type as the client's file has it, or that it has none. */
            type: (type: string | null) => type ?? t('form.noType'),
            /** Why a request was refused, in one sentence. The figures and days in it are the server's. */
            refusal: (err: unknown): string => {
                const because = refusedBecause(err) as (Record<string, unknown> & { reason: string }) | null;
                const reason = because?.reason === 'RUNS_MAX' ? `RUNS_MAX_${String(because.of)}` : because?.reason;
                if (!because || !t.has(`refused.${reason}`)) return t((err as { status?: number } | null)?.status === 404 ? 'refused.NOT_FOUND' : 'refused.OTHER');
                const dayOf = (name: string) => (typeof because[name] === 'string' ? words.day(because[name] as string) : '');
                return t(`refused.${reason}`, { max: typeof because.max === 'number' ? words.number(because.max) : '', from: dayOf('from'), to: dayOf('to') });
            },
        }),
        [words, t, tCount],
    );
}
export type AgeingWords = ReturnType<typeof useAgeingWords>;

/** From the dashboard down to the list of ageings. */
export function useAgeingCrumbs(tenantSlug: string, audit: { id: string } | undefined) {
    const ta = useTranslations('audits');
    const { t, tInventory } = useAgeingWords();
    return [
        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
        { label: ta('crumb.audits'), href: `/t/${tenantSlug}/audits` },
        { label: tInventory('title'), href: inventoryHref(tenantSlug, audit?.id) },
        { label: t('title'), href: ageingsHref(tenantSlug, audit?.id) },
    ];
}

/** What the thresholds were, in one line. */
export function thresholdsSaid(run: Pick<AgeingRunSummary, 'parameters'>, words: AgeingWords): string {
    const { slowDays, obsoleteDays, yearsLimit } = run.parameters;
    return words.t('result.thresholds', { slow: words.number(slowDays), obsolete: words.number(obsoleteDays), years: words.decimal(yearsLimit) });
}
