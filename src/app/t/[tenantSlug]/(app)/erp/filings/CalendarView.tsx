'use client';

/**
 * The year's filings by the day they are due (Inflect Business P19): where
 * each stands, whose it is, and the one thing to do next, which opens the
 * place where it is done. A filing marked not required that is owed after all
 * is opened again from here. Nothing is decided here.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { calendarRowHref, calendarStanding, CALENDAR_STANDING_VARIANT, nextStepHref, type CalendarRowWire } from '@/lib/erp/filing/filing-ui';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useClosePeople } from '../close/use-people';
import type { FilingViewProps } from './FilingsClient';
import { ReopenFilingModal, type ReopenableFiling } from './ReopenFilingModal';
import { useFilingPeriod } from './use-filing-words';

export function CalendarView({ bookId, year, calendar, userId, filterDefs, strip, notice, refresh, archived, decide }: FilingViewProps) {
    const t = useTranslations('modules');
    const push = useGuardedPush();
    const { tenantSlug } = useTenantContext();
    const nameOf = useClosePeople(userId);
    const period = useFilingPeriod();
    const toast = useToast();
    const [reopening, setReopening] = useState<ReopenableFiling | null>(null);
    const mayReopen = Boolean(calendar?.can.reopenFiling) && !archived;
    const { state } = useFilters();
    const service = state.service?.[0];
    const standing = state.standing?.[0];
    const rows = useMemo(
        () => (calendar?.rows ?? []).filter((r) => (!service || r.service === service) && (!standing || calendarStanding(r) === standing)),
        [calendar, service, standing],
    );

    const columns = useMemo(
        () =>
            createColumns<CalendarRowWire>([
                {
                    id: 'filing',
                    header: t('erp.filings.calendar.colFiling'),
                    accessorFn: (r) => r.service,
                    cell: ({ row: { original: r } }) => (
                        <span className="flex flex-col">
                            <span className="font-medium text-content-emphasis">{t(`erp.filings.service.${r.service}`)}</span>
                            <span className="text-xs text-content-muted">
                                {r.datasetKind ? t('erp.filings.calendar.kindPeriod', { kind: t(`erp.filings.datasetKind.${r.datasetKind}`), period: period(r.periodLabel, true) }) : period(r.periodLabel)}
                            </span>
                        </span>
                    ),
                },
                {
                    id: 'due',
                    header: t('erp.filings.calendar.colDue'),
                    accessorFn: (r) => r.correctionDueDay ?? r.dueDay ?? '',
                    cell: ({ row: { original: r } }) => {
                        const day = r.correctionDueDay ?? r.dueDay;
                        const note = r.correctionDueDay ? 'correctBy' : r.moved ? 'moved' : null;
                        return (
                            <span className="flex flex-col whitespace-nowrap">
                                <span className={r.overdue ? 'text-content-error' : 'text-content-default'}>{day ? formatDate(day) : t('erp.filings.calendar.noDay')}</span>
                                {note && <span className="text-xs text-content-muted">{t(`erp.filings.calendar.${note}`)}</span>}
                            </span>
                        );
                    },
                },
                {
                    id: 'standing',
                    header: t('erp.filings.calendar.colStanding'),
                    accessorFn: (r) => calendarStanding(r),
                    cell: ({ row }) => {
                        const value = calendarStanding(row.original);
                        return <StatusBadge variant={CALENDAR_STANDING_VARIANT[value]}>{t(`erp.filings.standing.${value}`)}</StatusBadge>;
                    },
                },
                {
                    id: 'step',
                    header: t('erp.filings.calendar.colStep'),
                    accessorFn: (r) => r.nextStep,
                    cell: ({ row: { original: r } }) => {
                        const words = t(`erp.filings.nextStep.${r.nextStep}`);
                        const href = bookId ? nextStepHref(tenantSlug, bookId, r) : null;
                        const { filing } = r;
                        const reopen = r.nextStep === 'REOPEN_FILING' && filing && mayReopen ? { id: filing.id, version: filing.version, service: r.service, periodLabel: r.periodLabel } : null;
                        if (!href && !reopen) return <span className="text-content-muted">{words}</span>;
                        return (
                            <Button
                                variant="secondary"
                                size="sm"
                                id={`erp-filings-step-${r.service}-${r.periodLabel}`}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    if (reopen) setReopening(reopen);
                                    else if (r.nextStep === 'DECIDE_SCOPE') decide(r.service);
                                    else if (href) push(href);
                                }}
                            >
                                {words}
                            </Button>
                        );
                    },
                },
                {
                    id: 'owner',
                    header: t('erp.filings.calendar.colOwner'),
                    cell: ({ row }) => <span className="text-content-muted">{row.original.ownerUserId ? nameOf(row.original.ownerUserId) : '—'}</span>,
                },
            ]),
        [t, period, nameOf, bookId, tenantSlug, push, decide, mayReopen],
    );

    const empty = !bookId
        ? { title: t('erp.filings.noBooks'), description: t('erp.filings.noBooksDesc') }
        : service || standing
          ? { title: t('erp.filings.calendar.emptyMatchingTitle'), description: t('erp.filings.emptyMatchingDesc') }
          : { title: t('erp.filings.calendar.noFilings', { year }), description: t('erp.filings.calendar.noFilingsDesc') };

    return (
        <EntityListPage<CalendarRowWire>
            header={{ title: t('erp.filings.title'), description: t('erp.filings.description') }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs }}
            table={{
                data: rows,
                columns,
                loading: Boolean(bookId) && !calendar && !notice,
                getRowId: (r) => `${r.service}|${r.periodLabel}`,
                selectionEnabled: false,
                onRowClick: ({ original: r }) => {
                    if (!bookId) return;
                    if (r.position === 'UNDECIDED' && !r.packet) decide(r.service);
                    else push(calendarRowHref(tenantSlug, bookId, r));
                },
                'data-testid': 'erp-filings-calendar-table',
                resourceName: (plural) => (plural ? t('erp.filings.calendar.resourcePlural') : t('erp.filings.calendar.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
        >
            {reopening && (
                <ReopenFilingModal
                    filing={reopening}
                    onClose={() => setReopening(null)}
                    onStale={() => {
                        setReopening(null);
                        toast.error(t('erp.filings.refusal.ERP_STALE_VERSION'));
                        refresh();
                    }}
                    onDone={() => {
                        setReopening(null);
                        toast.success(t('erp.filings.reopen.done'));
                        refresh();
                    }}
                />
            )}
        </EntityListPage>
    );
}
