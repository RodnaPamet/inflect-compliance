'use client';

/**
 * What went out of ERP and nobody has confirmed (Inflect Business P27), the
 * most urgent first. Unknown is neither done nor failed: each line opens the
 * page where a person records what they found out.
 */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { knownOr, UNSETTLED_STATES, unsettledHref, unsettledPath, type UnsettledRow, type UnsettledWire } from '@/lib/erp/cutover/cutover-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useClosePeople } from '../close/use-people';
import type { CutoverViewProps } from './CutoverClient';

export function UnconfirmedView({ bookId, userId, filterDefs, switcher, onRestore }: CutoverViewProps & { onRestore: () => void }) {
    const t = useTranslations('modules');
    const push = useGuardedPush();
    const { tenantSlug } = useTenantContext();
    const nameOf = useClosePeople(userId);
    const read = useTenantSWR<UnsettledWire>(bookId ? unsettledPath(bookId) : null);
    const effects = read.data?.effects ?? [];
    const withheld = read.data?.withheld ?? { count: 0, overdue: 0 };

    const columns = useMemo(
        () =>
            createColumns<UnsettledRow>([
                { id: 'kind', header: t('erp.cutover.unconfirmed.colKind'), accessorFn: (e) => e.kind, cell: ({ row }) => <span className="font-medium text-content-emphasis">{t(`erp.cutover.unsettled.${row.original.kind}`)}</span> },
                { id: 'state', header: t('erp.cutover.unconfirmed.colState'), cell: ({ row }) => t(`erp.cutover.unsettledState.${knownOr(UNSETTLED_STATES, row.original.state)}`) },
                { id: 'since', header: t('erp.cutover.unconfirmed.colSince'), accessorFn: (e) => e.since, cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{row.original.since.length === 10 ? formatDate(row.original.since) : formatDateTime(row.original.since)}</span> },
                {
                    id: 'due',
                    header: t('erp.cutover.unconfirmed.colDue'),
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-tight">
                            <span className="whitespace-nowrap">{row.original.dueOn ? formatDate(row.original.dueOn) : '—'}</span>
                            {row.original.overdue && <StatusBadge variant="error">{t('erp.cutover.unconfirmed.overdue')}</StatusBadge>}
                        </span>
                    ),
                },
                { id: 'owner', header: t('erp.cutover.unconfirmed.colOwner'), cell: ({ row }) => <span className="text-content-muted">{row.original.ownerUserId ? nameOf(row.original.ownerUserId) : t('erp.cutover.unconfirmed.nobody')}</span> },
                {
                    id: 'open',
                    header: '',
                    cell: ({ row }) => {
                        const href = unsettledHref(tenantSlug, row.original);
                        if (href === null) return <span className="text-xs text-content-muted">{t('erp.cutover.unconfirmed.inCrm')}</span>;
                        return (
                            <Button
                                variant="secondary"
                                size="sm"
                                id={`erp-cutover-unconfirmed-${row.original.id}`}
                                onClick={() => (row.original.kind === 'LOST_EFFECT' ? onRestore() : push(href))}
                            >
                                {t('erp.cutover.unconfirmed.open')}
                            </Button>
                        );
                    },
                },
            ]),
        [t, nameOf, tenantSlug, push, onRestore],
    );

    return (
        <EntityListPage<UnsettledRow>
            header={{ title: t('erp.cutover.title'), description: t('erp.cutover.unconfirmed.description') }}
            kpis={switcher}
            banner={
                <div className="space-y-compact empty:hidden">
                    {read.error && <InlineNotice variant="error" id="erp-cutover-unconfirmed-failed">{t('erp.cutover.loadFailed')}</InlineNotice>}
                    {effects.length > 0 && <InlineNotice variant="info" id="erp-cutover-unconfirmed-rule">{t('erp.cutover.unconfirmed.rule')}</InlineNotice>}
                    {withheld.count > 0 && (
                        <InlineNotice variant="warning" id="erp-cutover-withheld">
                            {t('erp.cutover.unconfirmed.withheld', { count: withheld.count })}
                            {withheld.overdue > 0 && ` ${t('erp.cutover.unconfirmed.withheldOverdue', { count: withheld.overdue })}`}
                        </InlineNotice>
                    )}
                    {read.data?.truncated && <InlineNotice variant="warning" id="erp-cutover-unconfirmed-more">{t('erp.cutover.unconfirmed.truncated')}</InlineNotice>}
                </div>
            }
            filters={{ defs: filterDefs }}
            table={{
                data: effects,
                columns,
                loading: read.isLoading && !read.data,
                getRowId: (e) => `${e.kind}:${e.id}`,
                selectionEnabled: false,
                'data-testid': 'erp-cutover-unconfirmed-table',
                resourceName: (plural) => (plural ? t('erp.cutover.unconfirmed.resourcePlural') : t('erp.cutover.unconfirmed.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={BulletList}
                        title={t(withheld.count > 0 ? 'erp.cutover.unconfirmed.noneYours' : 'erp.cutover.unconfirmed.none')}
                        description={t(withheld.count > 0 ? 'erp.cutover.unconfirmed.noneYoursDesc' : 'erp.cutover.unconfirmed.noneDesc')}
                    />
                ),
            }}
        />
    );
}
