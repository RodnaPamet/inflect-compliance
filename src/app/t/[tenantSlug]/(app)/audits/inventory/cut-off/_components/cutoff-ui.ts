'use client';

/** The addresses and words the pages of a cut-off test share (Infleqt Audit 7e). The server answers with codes; here they become sentences. */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';

import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CutoffTestSummary, CutoffTestView } from '@/app-layer/usecases/audit-inventory-cutoff';
import type { CutoffOutcome } from '@/lib/audit-inventory/cutoff';

import { refusedBecause } from '../../../datasets/_components/dataset-ui';
import { useCountWords } from '../../counts/_components/count-ui';
import { inventoryHref } from '../../_components/inventory-ui';

export const CUTOFF_PATH = '/audits/inventory/cut-off';
export const cutoffTestsPath = (auditId: string) => `${CUTOFF_PATH}?auditId=${encodeURIComponent(auditId)}`;
export const cutoffTestPath = (testId: string) => `${CUTOFF_PATH}/${encodeURIComponent(testId)}`;
export const cutoffDocumentsPath = (testId: string, after?: string) => `${cutoffTestPath(testId)}/documents${after ? `?after=${encodeURIComponent(after)}` : ''}`;
export const cutoffNumberPath = (testId: string, docNo: string, flow: 'IN' | 'OUT') => `${cutoffTestPath(testId)}/document?${new URLSearchParams({ docNo, flow }).toString()}`;

export const cutoffTestsHref = (tenantSlug: string, auditId?: string) => `/t/${tenantSlug}/audits/inventory/cut-off${auditId ? `?audit=${encodeURIComponent(auditId)}` : ''}`;
export const newCutoffHref = (tenantSlug: string, auditId?: string) => `/t/${tenantSlug}/audits/inventory/cut-off/new${auditId ? `?audit=${encodeURIComponent(auditId)}` : ''}`;
export const cutoffHref = (tenantSlug: string, testId: string) => `/t/${tenantSlug}/audits/inventory/cut-off/${encodeURIComponent(testId)}`;

/** Of an outcome, how it is shown. */
export const OUTCOME_VARIANT: Record<CutoffOutcome, StatusBadgeVariant> = {
    NOT_CHECKED: 'neutral',
    RIGHT_SIDE: 'success',
    BOOKED_TOO_LATE: 'error',
    BOOKED_TOO_EARLY: 'error',
    NOT_BOOKED: 'error',
    NOT_BOOKED_MOVED_AFTER: 'success',
    NOT_PRODUCED: 'warning',
};

/** Where its conclusion stands, as a count's and a calculation's. */
export function standingOfCutoff(test: Pick<CutoffTestView, 'conclusions' | 'conclusionOutOfDate'>): { key: 'none' | 'outOfDate' | 'notReviewed' | 'reviewed'; variant: StatusBadgeVariant } {
    const last = test.conclusions[0];
    if (!last) return { key: 'none', variant: 'neutral' };
    if (test.conclusionOutOfDate) return { key: 'outOfDate', variant: 'warning' };
    return last.review === null ? { key: 'notReviewed', variant: 'info' } : { key: 'reviewed', variant: 'success' };
}

/** The same, of a test in the list. */
export function standingOfSummary(conclusion: CutoffTestSummary['conclusion']): { key: 'none' | 'outOfDate' | 'notReviewed' | 'reviewed'; variant: StatusBadgeVariant } {
    if (conclusion === null) return { key: 'none', variant: 'neutral' };
    if (conclusion.outOfDate) return { key: 'outOfDate', variant: 'warning' };
    return conclusion.reviewed === null ? { key: 'notReviewed', variant: 'info' } : { key: 'reviewed', variant: 'success' };
}

export function useCutoffWords() {
    const words = useCountWords();
    const t = useTranslations('auditInventoryCutoff');
    const tCount = words.t;
    return useMemo(
        () => ({
            ...words,
            t,
            /** What the pages of a test count say of a conclusion is said here too. */
            tCount,
            name: ({ number: of }: { number: number }) => t('name', { number: of }),
            /** A correction with its sign; what is not known says so. */
            correction: (amount: string | null, currency: string | null) => (amount === null ? t('valueNotKnown') : `${amount.startsWith('-') ? '−' : amount === '0' ? '' : '+'}${words.cents(amount.replace('-', ''), currency)}`),
            /** Why a request was refused, in one sentence. The figures and days in it are the server's. */
            refusal: (err: unknown): string => {
                const because = refusedBecause(err) as (Record<string, unknown> & { reason: string }) | null;
                const reason = because?.reason === 'CUTOFF_TESTS_MAX' ? `CUTOFF_TESTS_MAX_${String(because.of)}` : because?.reason;
                if (!because || !t.has(`refused.${reason}`)) return t((err as { status?: number } | null)?.status === 404 ? 'refused.NOT_FOUND' : 'refused.OTHER');
                const dayOf = (name: string) => (typeof because[name] === 'string' ? words.day(because[name] as string) : '');
                const count = (name: string) => (typeof because[name] === 'number' ? words.number(because[name] as number) : '');
                return t(`refused.${reason}`, { max: count('max'), from: dayOf('from'), to: dayOf('to') });
            },
        }),
        [words, t, tCount],
    );
}
export type CutoffWords = ReturnType<typeof useCutoffWords>;

/** From the dashboard down to the list of cut-off tests. */
export function useCutoffCrumbs(tenantSlug: string, audit: { id: string } | undefined) {
    const ta = useTranslations('audits');
    const { t, tInventory } = useCutoffWords();
    return [
        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
        { label: ta('crumb.audits'), href: `/t/${tenantSlug}/audits` },
        { label: tInventory('title'), href: inventoryHref(tenantSlug, audit?.id) },
        { label: t('title'), href: cutoffTestsHref(tenantSlug, audit?.id) },
    ];
}
