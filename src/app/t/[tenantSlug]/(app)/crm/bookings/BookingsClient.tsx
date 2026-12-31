'use client';

/**
 * CRM's bookings (Inflect Business P08.3c): the meetings held for customers
 * on the team's booking schedules.
 *
 *   View      what is coming (from yesterday on), the coming bookings that
 *             need somebody (the host's calendar now disagrees, or the host
 *             can no longer open CRM), or the thirty days before today: the
 *             page's segmented view, one of them always shown
 *   Schedule  every schedule, or one; Status: every status, or one: the
 *             toolbar's filters (`filter-defs.ts`)
 *
 * The view, the filters and the open booking (`booking=<id>`) live in the
 * URL. Holding a time is one command with its own id, kept while the same
 * hold is retried; every other change names the version on screen. After
 * each one the list and the sheet read again.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable, useColumnsDropdown } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCrmT, useMemberName } from '../_shared/use-crm-ui';
import { BookTimeModal } from './BookTimeModal';
import { BookingSheet } from './BookingSheet';
import { buildCrmBookingFilters, CRM_BOOKING_FILTER_KEYS } from './filter-defs';
import {
    BOOKING_STATUS_VARIANT,
    BOOKING_VIEWS,
    bookingListPath,
    bookingRecordIdOf,
    bookingStatusOf,
    bookingViewOf,
    bookingWhen,
    type BookingListQuery,
    type BookingScheduleWire,
    type BookingView,
    type BookingWire,
} from './bookings-ui';

type BookingLocation = { view: BookingView; booking: string | null };
type ListWire = { items: BookingWire[]; truncated: boolean };

interface Props {
    initial: ListWire;
    /** The API path the server read `initial` with. */
    initialPath: string;
    /** When the server listed `initial` (ISO): the day the views' ranges are named from. */
    listedAt: string;
    /** The view and the open booking the URL named when the server rendered. */
    initialLocation: BookingLocation;
    /** The toolbar filters the URL named. */
    initialFilters: Record<string, string>;
    /** The active schedules, for the filter and the book dialog. */
    schedules: BookingScheduleWire[];
    /** Holds `crm.accounts_manage`: is offered the book dialog. */
    mayBook: boolean;
}

function readLocation(): BookingLocation {
    const params = new URLSearchParams(window.location.search);
    return { view: bookingViewOf(params.get('view')), booking: bookingRecordIdOf(params.get('booking')) };
}

/** Writes them back, leaving the toolbar filters' own parameters to the filters. What is coming and no booking leave the URL bare. */
function writeLocation(next: BookingLocation): void {
    const url = new URL(window.location.href);
    if (next.view !== 'upcoming') url.searchParams.set('view', next.view);
    else url.searchParams.delete('view');
    if (next.booking) url.searchParams.set('booking', next.booking);
    else url.searchParams.delete('booking');
    window.history.replaceState(window.history.state, '', url.toString());
}

function useFilterDefs(schedules: Props['schedules']) {
    const t = useCrmT();
    const tGroup = useTranslations('common.filterGroups');
    const options = useMemo(() => schedules.map((s) => ({ id: s.id, label: s.scheduleLabel })), [schedules]);
    return useMemo(() => buildCrmBookingFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), options), [t, tGroup, options]);
}

export function BookingsClient(props: Props) {
    const filters = useFilterDefs(props.schedules);
    const filterCtx = useFilterContext(filters, [...CRM_BOOKING_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <BookingsInner {...props} filterDefs={filters} />
        </FilterProvider>
    );
}

function BookingsInner({ initial, initialPath, listedAt, initialLocation, schedules, mayBook, filterDefs }: Props & { filterDefs: ReturnType<typeof useFilterDefs> }) {
    const t = useCrmT();
    const memberName = useMemberName(t('crm.common.unknownMember'));
    const { state } = useFilters();
    const [location, setLocation] = useState<BookingLocation>(initialLocation);
    const [booking, setBooking] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [refreshToken, setRefreshToken] = useState(0);

    useEffect(() => {
        const sync = () => setLocation(readLocation());
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const go = useCallback((next: BookingLocation) => {
        writeLocation(next);
        setLocation(next);
    }, []);

    const query: BookingListQuery = useMemo(
        () => ({ view: location.view, scheduleId: bookingRecordIdOf(state.schedule?.[0]), status: bookingStatusOf(state.status?.[0]) }),
        [location.view, state.schedule, state.status],
    );
    // The range a view reads is named by the day the server listed on, so the
    // path it read stays the path here, and no clock is read while drawing.
    const listedOn = useMemo(() => new Date(listedAt), [listedAt]);
    const path = bookingListPath(query, listedOn);
    const { data, error, mutate } = useTenantSWR<ListWire>(path, path === initialPath ? { fallbackData: initial } : {});
    const rows = data?.items ?? [];
    const withoutHost = rows.filter((r) => r.hostAway === true).length;

    const onSettled = useCallback(() => {
        void mutate();
        setRefreshToken((n) => n + 1);
    }, [mutate]);

    const { setColumnVisibility, columnVisibility, orderColumns, dropdown: columnsDropdown } = useColumnsDropdown({
        storageKey: 'inflect:col-vis:crm-bookings',
        columns: [
            { id: 'when', label: t('crm.bookings.colWhen'), alwaysVisible: true },
            { id: 'person', label: t('crm.bookings.colPerson') },
            { id: 'status', label: t('crm.bookings.colStatus') },
            { id: 'schedule', label: t('crm.bookings.colSchedule') },
            { id: 'host', label: t('crm.bookings.colHost') },
        ],
    });

    const columns = useMemo(
        () =>
            orderColumns(createColumns<BookingWire>([
                {
                    id: 'when',
                    header: t('crm.bookings.colWhen'),
                    accessorFn: (r) => r.startsAt,
                    cell: ({ row }) => {
                        const when = bookingWhen(row.original);
                        return (
                            <span className="flex flex-col">
                                <span className="font-medium text-content-default">{formatDate(when.localDate)}</span>
                                <span className="text-xs text-content-muted">{t('crm.bookings.timesInZone', { times: when.times, zone: row.original.timeZone })}</span>
                            </span>
                        );
                    },
                },
                {
                    id: 'person',
                    header: t('crm.bookings.colPerson'),
                    accessorFn: (r) => r.personName,
                    cell: ({ row }) => <span>{row.original.personName}</span>,
                },
                {
                    id: 'status',
                    header: t('crm.bookings.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-tight">
                            <StatusBadge variant={BOOKING_STATUS_VARIANT[row.original.status]} size="sm">
                                {t(`crm.bookings.status.${row.original.status}`)}
                            </StatusBadge>
                            {row.original.calendarConflict === true && (
                                <StatusBadge variant="error" size="sm">
                                    {t('crm.bookings.conflictBadge')}
                                </StatusBadge>
                            )}
                            {row.original.hostAway === true && (
                                <StatusBadge variant="error" size="sm">
                                    {t('crm.bookings.hostAwayBadge')}
                                </StatusBadge>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'schedule',
                    header: t('crm.bookings.colSchedule'),
                    accessorFn: (r) => r.scheduleLabel,
                    cell: ({ row }) => <span className="text-content-muted">{row.original.scheduleLabel}</span>,
                },
                {
                    id: 'host',
                    header: t('crm.bookings.colHost'),
                    accessorFn: (r) => r.hostUserId,
                    cell: ({ row }) => <span className="text-content-muted">{memberName(row.original.hostUserId)}</span>,
                },
            ])),
        [t, memberName, orderColumns],
    );

    const emptyState = <EmptyState title={t(`crm.bookings.empty.${location.view}.title`)} description={t(`crm.bookings.empty.${location.view}.desc`)} />;

    return (
        <ListPageShell>
            <ListPageShell.Header>
                <PageHeader
                    title={t('crm.bookings.title')}
                    description={t('crm.bookings.description')}
                    actions={
                        mayBook ? (
                            <Button
                                variant="secondary"
                                icon={<Plus />}
                                onClick={() => {
                                    setNotice(null);
                                    setBooking(true);
                                }}
                                disabled={schedules.length === 0}
                                id="crm-booking-new"
                            >
                                {t('crm.bookings.newBooking')}
                            </Button>
                        ) : undefined
                    }
                    data-testid="entity-list-header"
                />
            </ListPageShell.Header>

            <ListPageShell.Filters className="space-y-default">
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('crm.bookings.view.label')}
                    selected={location.view}
                    selectAction={(value) => go({ ...location, view: bookingViewOf(value) })}
                    options={BOOKING_VIEWS.map((value) => ({ value, id: `crm-bookings-view-${value}`, label: t(`crm.bookings.view.${value}`) }))}
                />
                <FilterToolbar filters={filterDefs} actions={columnsDropdown} />
                {error && !data && (
                    <InlineNotice variant="error" id="crm-bookings-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                )}
                {notice && (
                    <InlineNotice variant="success" id="crm-bookings-notice">
                        {notice}
                    </InlineNotice>
                )}
                {mayBook && schedules.length === 0 && (
                    <InlineNotice variant="info" id="crm-bookings-no-schedule">
                        {t('crm.bookings.noScheduleHint')}
                    </InlineNotice>
                )}
                {location.view === 'upcoming' && withoutHost > 0 && (
                    <InlineNotice variant="warning" id="crm-bookings-host-away">
                        {t('crm.bookings.hostAwayHint', { count: withoutHost })}
                    </InlineNotice>
                )}
                {data?.truncated && (
                    <InlineNotice variant="warning" id="crm-bookings-truncated">
                        {t('crm.bookings.truncated', { count: rows.length })}
                    </InlineNotice>
                )}
            </ListPageShell.Filters>

            <ListPageShell.Body>
                <DataTable<BookingWire>
                    fillBody
                    data={rows}
                    columns={columns}
                    getRowId={(r) => r.id}
                    onRowClick={(row) => go({ ...location, booking: row.original.id })}
                    selectionEnabled={false}
                    columnVisibility={columnVisibility}
                    onColumnVisibilityChange={setColumnVisibility}
                    data-testid="crm-bookings-table"
                    resourceName={(plural) => (plural ? t('crm.bookings.resourcePlural') : t('crm.bookings.resourceSingular'))}
                    emptyState={emptyState}
                />
            </ListPageShell.Body>

            {booking && (
                <BookTimeModal
                    schedules={schedules}
                    onClose={() => setBooking(false)}
                    onHeld={(held) => {
                        onSettled();
                        setNotice(t('crm.bookings.book.heldNotice', { person: held.personName }));
                    }}
                />
            )}
            {location.booking && (
                <BookingSheet
                    bookingId={location.booking}
                    refreshToken={refreshToken}
                    memberName={memberName}
                    onOpenBooking={(id) => go({ ...location, booking: id })}
                    onSettled={onSettled}
                    onClose={() => go({ ...location, booking: null })}
                />
            )}
        </ListPageShell>
    );
}
