'use client';

/** The addresses and words the pages of a margin share (Infleqt Audit 8a). The server answers with codes; here they become sentences. */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';

import { marginPercent, type MarginFigure, type MarginPeriod } from '@/lib/audit-inventory/margin';

import { refusedBecause } from '../../datasets/_components/dataset-ui';
import { useCountWords } from '../../inventory/counts/_components/count-ui';
import { RUNS_PATH } from '../../inventory/valuation/_components/valuation-ui';

export const marginsPath = (auditId: string) => `${RUNS_PATH}?${new URLSearchParams({ auditId, procedure: 'MARGIN' }).toString()}`;

export const marginsHref = (tenantSlug: string, auditId?: string) => `/t/${tenantSlug}/audits/profitability${auditId ? `?audit=${encodeURIComponent(auditId)}` : ''}`;
export const newMarginHref = (tenantSlug: string, auditId?: string, salesId?: string) =>
    `/t/${tenantSlug}/audits/profitability/new?${new URLSearchParams({ ...(auditId ? { audit: auditId } : {}), ...(salesId ? { sales: salesId } : {}) }).toString()}`;
export const marginHref = (tenantSlug: string, runId: string) => `/t/${tenantSlug}/audits/profitability/${encodeURIComponent(runId)}`;
/** A product group as the results are asked for it (8c): `=` and its name, or `-` for the lines that name none. */
export const groupParam = (group: string | null) => (group === null ? '-' : `=${group}`);
export const marginResultsPath = (runId: string, after?: string, group?: string | null) =>
    `${RUNS_PATH}/${encodeURIComponent(runId)}/results?${new URLSearchParams({ outcome: 'LISTED', ...(group === undefined ? {} : { group: groupParam(group) }), ...(after ? { after } : {}) }).toString()}`;

export function useMarginWords() {
    const words = useCountWords();
    const t = useTranslations('auditProfitability');
    return useMemo(() => {
        const inTenths = new Intl.NumberFormat(words.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'negative' });
        return {
            ...words,
            t,
            tCount: words.t,
            name: ({ number: of }: { number: number }) => t('name', { number: of }),
            items: (count: number) => t('items', { count, items: words.number(count) }),
            groupCount: (count: number) => t('groups', { count, groups: words.number(count) }),
            group: (group: string | null) => group ?? t('noGroup'),
            /** Margin as a part of revenue, or why there is none. */
            percent: (figure: Pick<MarginFigure, 'lines' | 'revenueLines' | 'costedLines' | 'revenue' | 'margin'>) => {
                const { percent, why } = marginPercent(figure);
                return percent === null ? t(`run.marginNotGiven.${why!}`) : `${inTenths.format(Number(percent))}%`;
            },
            /** A period by its first day: the month, the quarter or the year. */
            periodName: (startOn: string, period: MarginPeriod) => {
                const [year, month] = [Number(startOn.slice(0, 4)), Number(startOn.slice(5, 7))];
                if (period === 'YEAR') return String(year);
                if (period === 'QUARTER') return `Q${Math.ceil(month / 3)} ${year}`;
                return new Intl.DateTimeFormat(words.locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
            },
            /** Why a request was refused, in one sentence. */
            refusal: (err: unknown): string => {
                const because = refusedBecause(err) as (Record<string, unknown> & { reason: string }) | null;
                const reason = because?.reason === 'RUNS_MAX' ? `RUNS_MAX_${String(because.of)}` : because?.reason;
                if (!because || !t.has(`refused.${reason}`)) return t((err as { status?: number } | null)?.status === 404 ? 'refused.NOT_FOUND' : 'refused.OTHER');
                return t(`refused.${reason}`, { max: typeof because.max === 'number' ? words.number(because.max) : '' });
            },
        };
    }, [words, t]);
}
export type MarginWords = ReturnType<typeof useMarginWords>;

/** From the dashboard down to the list of margins. */
export function useMarginCrumbs(tenantSlug: string, audit: { id: string } | undefined) {
    const ta = useTranslations('audits');
    const { t } = useMarginWords();
    return [
        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
        { label: ta('crumb.audits'), href: `/t/${tenantSlug}/audits` },
        { label: t('title'), href: marginsHref(tenantSlug, audit?.id) },
    ];
}
