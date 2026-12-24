'use client';

/**
 * Who writes each area of the book now, and every planned move, newest first
 * (Inflect Business P27). A move opens on its own page; planning one sends
 * nothing and starts nothing.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    authorityPath, CUTOVER_ENDED_CODES, CUTOVER_STATUSES, CUTOVER_VARIANT, cutoversPath, knownOr, variantIn, type AuthorityWire, type CutoverAreaStanding, type CutoverListWire,
    type CutoverRow,
} from '@/lib/erp/cutover/cutover-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useClosePeople } from '../close/use-people';
import type { CutoverViewProps } from './CutoverClient';
import { PlanModal } from './PlanModal';

/** One area: ERP writes it since a day, or the former system still does. */
function AreaStanding({ standing }: { standing: CutoverAreaStanding }) {
    const t = useTranslations('modules');
    const inErp = standing.state === 'NATIVE';
    const moving = standing.state === 'PLANNED' || standing.state === 'FROZEN';
    return (
        <KPIStat
            size="sm"
            label={t(`erp.cutover.area.${standing.area}`)}
            value={t(inErp ? 'erp.cutover.writer.erp' : 'erp.cutover.writer.former')}
            description={
                inErp && standing.nativeFrom ? t('erp.cutover.writer.since', { day: formatDate(standing.nativeFrom) }) : moving ? t(`erp.cutover.writer.${standing.state as 'PLANNED' | 'FROZEN'}`) : undefined
            }
            data-testid={`erp-cutover-area-${standing.area}`}
        />
    );
}

export function MoveView({ bookId, books, userId, filterDefs, switcher, initial }: CutoverViewProps & { initial: CutoverListWire | null }) {
    const t = useTranslations('modules');
    const push = useGuardedPush();
    const { tenantSlug } = useTenantContext();
    const nameOf = useClosePeople(userId);
    const [planning, setPlanning] = useState(false);
    const read = useTenantSWR<CutoverListWire>(bookId ? cutoversPath(bookId) : null, { fallbackData: initial ?? undefined });
    const authority = useTenantSWR<AuthorityWire>(bookId ? authorityPath(bookId) : null);
    const list = read.data;
    const mismatches = authority.data?.mismatches ?? [];
    const erp = `/t/${tenantSlug}/erp`;
    const inBook = bookId ? `?book=${encodeURIComponent(bookId)}` : '';
    const open = (cutoverId: string) => push(`${erp}/cutover/${encodeURIComponent(cutoverId)}`);
    const archived = Boolean(books.find((b) => b.id === bookId)?.archived);

    const columns = useMemo(
        () =>
            createColumns<CutoverRow>([
                {
                    id: 'move',
                    header: t('erp.cutover.move.colMove'),
                    accessorFn: (c) => c.cutoverNo,
                    cell: ({ row }) => <span className="font-medium text-content-emphasis">{t('erp.cutover.move.no', { no: row.original.cutoverNo })}</span>,
                },
                {
                    id: 'state',
                    header: t('erp.cutover.move.colState'),
                    accessorFn: (c) => c.cutoverStatus,
                    cell: ({ row }) => (
                        <StatusBadge variant={variantIn(CUTOVER_VARIANT, row.original.cutoverStatus)}>{t(`erp.cutover.status.${knownOr(CUTOVER_STATUSES, row.original.cutoverStatus)}`)}</StatusBadge>
                    ),
                },
                { id: 'day', header: t('erp.cutover.move.colDay'), accessorFn: (c) => c.cutoverDay, cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.cutoverDay)}</span> },
                { id: 'areas', header: t('erp.cutover.move.colAreas'), cell: ({ row }) => row.original.areas.map((a) => t(`erp.cutover.area.${a.domain as CutoverAreaStanding['area']}`)).join(', ') },
                { id: 'former', header: t('erp.cutover.move.colFormer'), cell: ({ row }) => row.original.formerSystemLabel ?? <span className="text-content-muted">{t('erp.cutover.move.noFormer')}</span> },
                {
                    id: 'ended',
                    header: t('erp.cutover.move.colEnded'),
                    cell: ({ row }) => (
                        <span className="text-content-muted">{row.original.endedCode ? t(`erp.cutover.endedCode.${knownOr(CUTOVER_ENDED_CODES, row.original.endedCode)}`) : '—'}</span>
                    ),
                },
                { id: 'by', header: t('erp.cutover.move.colBy'), cell: ({ row }) => <span className="text-content-muted">{nameOf(row.original.createdByUserId)}</span> },
            ]),
        [t, nameOf],
    );

    const whyNot = !list || list.can.plan ? null : archived ? 'archived' : list.freeAreas.length === 0 ? 'allTaken' : 'others';
    return (
        <EntityListPage<CutoverRow>
            header={{
                title: t('erp.cutover.title'),
                description: t('erp.cutover.description'),
                actions: list?.can.plan ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setPlanning(true)} id="erp-cutover-new">
                        {t('erp.cutover.move.new')}
                    </Button>
                ) : undefined,
            }}
            kpis={
                <div className="space-y-default">
                    {switcher}
                    {list && list.areas.length > 0 && (
                        <div className="grid grid-cols-1 gap-default sm:grid-cols-2 md:grid-cols-3" id="erp-cutover-areas">
                            {list.areas.map((a) => (
                                <AreaStanding key={a.area} standing={a} />
                            ))}
                        </div>
                    )}
                    {bookId && (
                        <p className="flex flex-wrap items-center gap-x-compact gap-y-tight text-sm text-content-muted">
                            <span>{t('erp.cutover.move.before')}</span>
                            <Link href={`${erp}/migration${inBook}`} prefetch={false} className="text-content-emphasis underline" id="erp-cutover-to-migration">
                                {t('erp.cutover.move.toMigration')}
                            </Link>
                            <Link href={`${erp}/parallel${inBook}`} prefetch={false} className="text-content-emphasis underline" id="erp-cutover-to-parallel">
                                {t('erp.cutover.move.toParallel')}
                            </Link>
                        </p>
                    )}
                </div>
            }
            banner={
                <div className="space-y-compact empty:hidden">
                    {read.error && <InlineNotice variant="error" id="erp-cutover-failed">{t('erp.cutover.loadFailed')}</InlineNotice>}
                    {mismatches.map((m) => (
                        <InlineNotice key={`${m.code}-${m.area}`} variant="warning" data-testid={`erp-cutover-mismatch-${m.code}`}>
                            {t(`erp.cutover.mismatch.${m.code}`, { area: t(`erp.cutover.area.${m.area}`), count: m.count })}
                        </InlineNotice>
                    ))}
                    {authority.error && <InlineNotice variant="warning" id="erp-cutover-check-failed">{t('erp.cutover.move.checkFailed')}</InlineNotice>}
                    {list?.nextCursor && <InlineNotice variant="info" id="erp-cutover-more">{t('erp.cutover.move.more', { count: list.cutovers.length })}</InlineNotice>}
                    {whyNot && <InlineNotice variant="info" id="erp-cutover-why-not">{t(`erp.cutover.move.whyNot.${whyNot}`)}</InlineNotice>}
                </div>
            }
            filters={{ defs: filterDefs }}
            table={{
                data: list?.cutovers ?? [],
                columns,
                loading: read.isLoading && !list,
                getRowId: (c) => c.id,
                selectionEnabled: false,
                onRowClick: (row) => open(row.original.id),
                'data-testid': 'erp-cutover-table',
                resourceName: (plural) => (plural ? t('erp.cutover.move.resourcePlural') : t('erp.cutover.move.resourceSingular')),
                emptyState: bookId ? (
                    <EmptyState icon={BulletList} title={t('erp.cutover.move.noMoves')} description={t('erp.cutover.move.noMovesDesc')} />
                ) : (
                    <EmptyState icon={BulletList} title={t('erp.close.noBooks')} description={t('erp.close.noBooksDesc')} />
                ),
            }}
        >
            {planning && bookId && list && <PlanModal bookId={bookId} freeAreas={list.freeAreas} onClose={() => setPlanning(false)} onRefused={() => { void read.mutate(); void authority.mutate(); }} onDone={open} />}
        </EntityListPage>
    );
}
