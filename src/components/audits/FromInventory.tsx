'use client';

/**
 * The way back from a finding or a request to the inventory work it was raised from
 * (Infleqt Audit 7f): each count and calculation, as a link, with how many exceptions
 * are linked. Audit edition only, and never in the Client's pages: what the inventory
 * work found is the firm's.
 */
import { useMemo, type ReactNode } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { textLinkVariants } from '@/components/ui/typography';
import type { FollowUpsView } from '@/app-layer/usecases/audit-inventory-follow-ups';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useStoredEdition, useTenantHref } from '@/lib/tenant-context-provider';

const RUN_PAGES = { VALUATION: 'valuation', AGEING: 'ageing', COUNT_COMPARISON: 'comparison' } as const;

/** Null until it is known there is something to show; else its label and what it shows. */
export function useFromInventory(of: { findingId: string } | { requestId: string } | null): { label: string; content: ReactNode } | null {
    const t = useTranslations('auditInventoryExceptionLinks');
    const tenantHref = useTenantHref();
    const inEdition = useStoredEdition() === 'AUDIT';
    const query = of === null ? null : 'findingId' in of ? `findingId=${encodeURIComponent(of.findingId)}` : `requestId=${encodeURIComponent(of.requestId)}`;
    const { data } = useTenantSWR<FollowUpsView>(inEdition && query ? `/audits/inventory/follow-ups?${query}` : null);
    return useMemo(() => {
        // What it reads is the server's; anything else is nothing to show.
        if (!Array.isArray(data?.followUps) || data.followUps.length === 0) return null;
        const counted = new Map<string, number>();
        for (const one of data.followUps) {
            const id = (one.source === 'COUNT_LINE' ? one.countId : one.runId) ?? '';
            counted.set(id, (counted.get(id) ?? 0) + 1);
        }
        const content = (
            <span className="block space-y-1" id="from-inventory">
                <span className="block text-content-muted">{t('back.description', { count: data.followUps.length })}</span>
                {data.sources.map((source) => {
                    const href =
                        source.kind === 'COUNT'
                            ? tenantHref(`/audits/inventory/counts/${encodeURIComponent(source.id)}?tab=results`)
                            : tenantHref(`/audits/inventory/${RUN_PAGES[source.procedure as keyof typeof RUN_PAGES] ?? 'valuation'}/${encodeURIComponent(source.id)}`);
                    const label = source.kind === 'COUNT' ? t('back.COUNT', { number: source.number, label: source.label ?? '' }) : t(`back.${source.procedure ?? 'VALUATION'}`, { number: source.number });
                    return (
                        <span className="block" key={source.id}>
                            <Link href={href} className={textLinkVariants({ tone: 'link' })}>
                                {label}
                            </Link>{' '}
                            <span className="text-content-muted">({counted.get(source.id) ?? 0})</span>
                        </span>
                    );
                })}
                {data.truncated && <span className="block text-content-muted">{t('back.truncated')}</span>}
            </span>
        );
        return { label: t('back.title'), content };
    }, [data, t, tenantHref]);
}
