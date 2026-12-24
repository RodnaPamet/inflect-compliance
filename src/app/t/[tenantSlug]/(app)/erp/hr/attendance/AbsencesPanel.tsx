'use client';

/**
 * A month's absences (Inflect Business P22.3). A reason the reader may not
 * see is one neutral word, and the list offers no filter by reason.
 */
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable, useColumnsDropdown } from '@/components/ui/table';
import type { AbsenceView, HrAccess } from '@/lib/erp/hr/wire';
import { daysText, LoadMoreFooter } from '../_time/TimeBits';
import { ABSENCE_STATUS_VARIANT, awayReasonKey, ERP_STALE, hrTimePath } from '../_time/time-ui';
import { useHrSend, useHrTimeList, useHrTimeT } from '../_time/use-hr-time';
import { AbsenceSheet, type AbsenceAct } from './AbsenceSheet';
import { ABSENCE_FILTER_KEYS, buildAbsenceFilters, type PersonOption } from './filter-defs';
import { RecordAbsenceModal } from './RecordAbsenceModal';

interface Props {
    access: HrAccess;
    month: string;
    controls: ReactNode;
    personOptions: PersonOption[];
    /** The URL's filters, so the server renders the list the browser does. */
    initialFilters?: Record<string, string>;
}
type Notice = { tone: 'success' | 'error'; text: string } | null;

export function AbsencesPanel(props: Props) {
    const t = useHrTimeT();
    const tGroup = useTranslations('common.filterGroups');
    const filters = useMemo(
        () => buildAbsenceFilters(t, (key) => tGroup(key as Parameters<typeof tGroup>[0]), props.personOptions),
        [t, tGroup, props.personOptions],
    );
    const context = useFilterContext(filters, ABSENCE_FILTER_KEYS, { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={context}>
            <AbsencesList {...props} filterDefs={filters} />
        </FilterProvider>
    );
}

function AbsencesList({ access, month, controls, filterDefs }: Props & { filterDefs: ReturnType<typeof buildAbsenceFilters> }) {
    const t = useHrTimeT();
    const send = useHrSend();
    const { state, hasActive } = useFilters();
    const query = useMemo(() => ({ month, employmentId: state.person?.[0], status: state.status?.[0] }), [month, state.person, state.status]);
    const pageAfter = useCallback((cursor: string) => hrTimePath.absences({ ...query, cursor }), [query]);
    const list = useHrTimeList<AbsenceView>(hrTimePath.absences(query), pageAfter);
    const [open, setOpen] = useState<AbsenceView | null>(null);
    const [recording, setRecording] = useState(false);
    const [notice, setNotice] = useState<Notice>(null);
    const { reload, rows } = list;
    // The sheet shows the row as last read, so it always acts on the newest version.
    const shown = open ? rows.find((row) => row.id === open.id) ?? open : null;

    const act = useCallback(
        async (absence: AbsenceView, kind: AbsenceAct) => {
            setNotice(null);
            const expectedVersion = absence.version;
            const result =
                kind === 'cancel'
                    ? await send(hrTimePath.cancelAbsence(absence.id), { expectedVersion }, t('erp.hrTime.absences.failed.cancel'))
                    : await send(hrTimePath.decideAbsence(absence.id), { approve: kind === 'approve', expectedVersion }, t(`erp.hrTime.absences.failed.${kind}`));
            if (result.ok) setNotice({ tone: 'success', text: t(`erp.hrTime.absences.done.${kind}`) });
            else setNotice({ tone: 'error', text: result.reason === ERP_STALE ? t('erp.hrTime.common.stale') : result.message });
            reload();
        },
        [send, t, reload],
    );

    const { setColumnVisibility, columnVisibility, orderColumns, dropdown } = useColumnsDropdown({
        storageKey: 'inflect:col-vis:erp-hr-absences',
        columns: [
            { id: 'person', label: t('erp.hrTime.field.person'), alwaysVisible: true },
            { id: 'dates', label: t('erp.hrTime.field.dates') },
            { id: 'days', label: t('erp.hrTime.field.workingDays') },
            { id: 'reason', label: t('erp.hrTime.field.reason') },
            { id: 'status', label: t('erp.hrTime.field.status') },
        ],
    });
    const columns = useMemo(
        () =>
            orderColumns(
                createColumns<AbsenceView>([
                    {
                        id: 'person',
                        header: t('erp.hrTime.field.person'),
                        accessorFn: (row) => row.employeeName ?? row.employmentNumber,
                        cell: ({ row }) => (
                            <span className="flex flex-col">
                                <span className="font-medium text-content-default">{row.original.employeeName ?? row.original.employmentNumber}</span>
                                {row.original.employeeName && <span className="text-xs text-content-muted">{row.original.employmentNumber}</span>}
                            </span>
                        ),
                    },
                    {
                        id: 'dates',
                        header: t('erp.hrTime.field.dates'),
                        accessorFn: (row) => row.startsOn,
                        cell: ({ row }) => daysText(row.original.startsOn, row.original.endsOn),
                    },
                    {
                        id: 'days',
                        header: t('erp.hrTime.field.workingDays'),
                        accessorFn: (row) => row.workingDays,
                        cell: ({ row }) => <span className="tabular-nums">{row.original.workingDays}</span>,
                    },
                    {
                        id: 'reason',
                        header: t('erp.hrTime.field.reason'),
                        // One value for every row: a sort by reason would group the withheld ones.
                        accessorFn: () => '',
                        enableSorting: false,
                        cell: ({ row }) => t(awayReasonKey(row.original.absenceKind)),
                    },
                    {
                        id: 'status',
                        header: t('erp.hrTime.field.status'),
                        accessorFn: (row) => row.absenceStatus,
                        cell: ({ row }) => (
                            <StatusBadge variant={ABSENCE_STATUS_VARIANT[row.original.absenceStatus]} size="sm">
                                {t(`erp.hrTime.absenceStatus.${row.original.absenceStatus}`)}
                            </StatusBadge>
                        ),
                    },
                ]),
            ),
        [t, orderColumns],
    );

    const noticeBox = notice && (
        <InlineNotice variant={notice.tone} id="hr-absences-notice">
            {notice.text}
        </InlineNotice>
    );

    return (
        <>
            <ListPageShell.Filters className="space-y-default">
                {controls}
                <FilterToolbar
                    filters={filterDefs}
                    actions={
                        <>
                            {access.manage && (
                                <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => setRecording(true)} id="hr-absences-record">
                                    {t('erp.hrTime.absences.add')}
                                </Button>
                            )}
                            {dropdown}
                        </>
                    }
                />
                {!shown && noticeBox}
            </ListPageShell.Filters>
            <ListPageShell.Body>
                <DataTable<AbsenceView>
                    fillBody
                    data={rows}
                    columns={columns}
                    getRowId={(row) => row.id}
                    onRowClick={(row) => {
                        setNotice(null);
                        setOpen(row.original);
                    }}
                    loading={list.loading}
                    error={list.failed ? t('erp.hrTime.common.loadFailed') : undefined}
                    selectionEnabled={false}
                    columnVisibility={columnVisibility}
                    onColumnVisibilityChange={setColumnVisibility}
                    data-testid="hr-absences-table"
                    resourceName={(plural) => t(plural ? 'erp.hrTime.absences.resourcePlural' : 'erp.hrTime.absences.resourceSingular')}
                    emptyState={
                        <EmptyState
                            size="sm"
                            variant={hasActive ? 'no-results' : 'no-records'}
                            title={t(hasActive ? 'erp.hrTime.absences.noMatch' : 'erp.hrTime.absences.noAbsences')}
                            description={t(hasActive ? 'erp.hrTime.common.noMatchHint' : 'erp.hrTime.absences.noAbsencesHint')}
                        />
                    }
                />
                <LoadMoreFooter list={list} id="hr-absences-more" />
            </ListPageShell.Body>
            {shown && (
                <AbsenceSheet
                    absence={shown}
                    access={access}
                    notice={noticeBox}
                    onAct={act}
                    onMedicalSaved={reload}
                    onClose={() => setOpen(null)}
                />
            )}
            {recording && (
                <RecordAbsenceModal
                    mayRecordSickness={access.medical}
                    onClose={() => setRecording(false)}
                    onDone={() => {
                        setRecording(false);
                        setNotice({ tone: 'success', text: t('erp.hrTime.absences.recorded') });
                        reload();
                    }}
                />
            )}
        </>
    );
}
