'use client';

/**
 * A month's shifts (Inflect Business P22.3): planned and worked time, recorded
 * by hand or planned from the contract; a plan that was worked is confirmed,
 * and somebody else approves it in one go. Every filter is the API's, so the list is the server's answer.
 */
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Check, ClipboardCheck, Plus } from 'lucide-react';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable, useColumnsDropdown } from '@/components/ui/table';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { HrAccess, ShiftView } from '@/lib/erp/hr/wire';
import { LoadMoreFooter } from '../_time/TimeBits';
import { ERP_STALE, hrTimePath, SHIFT_STATUS_VARIANT, shiftTimes, shiftWorkedMinutes } from '../_time/time-ui';
import { useDurationText, useHrSend, useHrTimeList, useHrTimeT } from '../_time/use-hr-time';
import { buildShiftFilters, SHIFT_FILTER_KEYS, type PersonOption } from './filter-defs';
import { PlanShiftsModal } from './PlanShiftsModal';
import { RecordShiftModal } from './RecordShiftModal';
import { ShiftSheet } from './ShiftSheet';

/** The most shifts one approval or confirmation takes. */
const SHIFT_BATCH = 100;

interface Props {
    access: HrAccess;
    month: string;
    today: string;
    controls: ReactNode;
    personOptions: PersonOption[];
    /** The URL's filters, so the server renders the list the browser does. */
    initialFilters?: Record<string, string>;
}
type Notice = { tone: 'success' | 'warning' | 'error'; text: string } | null;

export function ShiftsPanel(props: Props) {
    const t = useHrTimeT();
    const tGroup = useTranslations('common.filterGroups');
    const filters = useMemo(
        () => buildShiftFilters(t, (key) => tGroup(key as Parameters<typeof tGroup>[0]), props.personOptions),
        [t, tGroup, props.personOptions],
    );
    const context = useFilterContext(filters, SHIFT_FILTER_KEYS, { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={context}>
            <ShiftsList {...props} filterDefs={filters} />
        </FilterProvider>
    );
}

function ShiftsList({ access, month, today, controls, filterDefs }: Props & { filterDefs: ReturnType<typeof buildShiftFilters> }) {
    const t = useHrTimeT();
    const send = useHrSend();
    const duration = useDurationText();
    const { state, hasActive } = useFilters();
    const query = useMemo(
        () => ({ month, employmentId: state.person?.[0], kind: state.kind?.[0], status: state.status?.[0] }),
        [month, state.person, state.kind, state.status],
    );
    const pageAfter = useCallback((cursor: string) => hrTimePath.shifts({ ...query, cursor }), [query]);
    const list = useHrTimeList<ShiftView>(hrTimePath.shifts(query), pageAfter);
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const [open, setOpen] = useState<ShiftView | null>(null);
    const [dialog, setDialog] = useState<'record' | 'plan' | null>(null);
    /** The planned shift whose times are being corrected. */
    const [correcting, setCorrecting] = useState<ShiftView | null>(null);
    const [notice, setNotice] = useState<Notice>(null);
    const [busy, setBusy] = useState(false);
    const { reload, rows } = list;
    // The sheet shows the row as last read, so it always acts on the newest version.
    const shown = open ? rows.find((row) => row.id === open.id) ?? open : null;

    const approve = useCallback(
        async (shifts: ShiftView[]) => {
            const ids = shifts.filter((shift) => shift.can.approve).map((shift) => shift.id);
            if (ids.length === 0) {
                setNotice({ tone: 'warning', text: t('erp.hrTime.shifts.nothingToApprove') });
                return;
            }
            setBusy(true);
            setNotice(null);
            for (let at = 0; at < ids.length; at += SHIFT_BATCH) {
                const result = await send(hrTimePath.approveShifts, { shiftIds: ids.slice(at, at + SHIFT_BATCH) }, t('erp.hrTime.shifts.approveFailed'));
                if (!result.ok) {
                    setNotice({ tone: 'error', text: result.message });
                    break;
                }
                // The list, read again below, says which were approved.
                setNotice({ tone: 'success', text: t('erp.hrTime.shifts.approvalSent') });
            }
            setBusy(false);
            setSelected(new Set());
            reload();
        },
        [send, t, reload],
    );

    const confirmShifts = useCallback(
        async (shifts: ShiftView[]) => {
            const ids = shifts.filter((shift) => shift.can.confirm).map((shift) => shift.id);
            if (ids.length === 0) {
                setNotice({ tone: 'warning', text: t('erp.hrTime.shifts.nothingToConfirm') });
                return;
            }
            setBusy(true);
            setNotice(null);
            let refused = 0;
            let failure: string | null = null;
            for (let at = 0; at < ids.length && failure === null; at += SHIFT_BATCH) {
                const result = await send<{ items: Array<{ outcome: string }> }>(
                    hrTimePath.confirmShifts,
                    { shiftIds: ids.slice(at, at + SHIFT_BATCH) },
                    t('erp.hrTime.shifts.confirmFailed'),
                );
                if (result.ok) refused += result.body.items.filter((item) => item.outcome === 'REFUSED').length;
                else failure = result.message;
            }
            if (failure !== null) setNotice({ tone: 'error', text: failure });
            else if (refused > 0) setNotice({ tone: 'warning', text: t('erp.hrTime.shifts.confirmRefused', { count: refused }) });
            else setNotice({ tone: 'success', text: t('erp.hrTime.shifts.confirmed') });
            setBusy(false);
            setSelected(new Set());
            reload();
        },
        [send, t, reload],
    );

    const voidShift = useCallback(
        async (shift: ShiftView) => {
            setNotice(null);
            const result = await send(hrTimePath.voidShift(shift.id), { expectedVersion: shift.version }, t('erp.hrTime.shifts.voidFailed'));
            if (result.ok) setNotice({ tone: 'success', text: t('erp.hrTime.shifts.voided') });
            else setNotice({ tone: 'error', text: result.reason === ERP_STALE ? t('erp.hrTime.common.stale') : result.message });
            reload();
        },
        [send, t, reload],
    );

    const settled = useCallback(
        (text: string) => {
            setDialog(null);
            setCorrecting(null);
            setNotice({ tone: 'success', text });
            reload();
        },
        [reload],
    );

    const { setColumnVisibility, columnVisibility, orderColumns, dropdown } = useColumnsDropdown({
        storageKey: 'inflect:col-vis:erp-hr-shifts',
        columns: [
            { id: 'when', label: t('erp.hrTime.field.when'), alwaysVisible: true },
            { id: 'person', label: t('erp.hrTime.field.person') },
            { id: 'kind', label: t('erp.hrTime.field.shiftKind') },
            { id: 'status', label: t('erp.hrTime.field.status') },
            { id: 'worked', label: t('erp.hrTime.field.worked') },
            { id: 'overtime', label: t('erp.hrTime.field.overtime') },
        ],
    });
    const columns = useMemo(
        () =>
            orderColumns(
                createColumns<ShiftView>([
                    {
                        id: 'when',
                        header: t('erp.hrTime.field.when'),
                        accessorFn: (row) => row.startsAt,
                        cell: ({ row }) => (
                            <span className="flex flex-col">
                                <span className="font-medium text-content-default">{formatDate(row.original.workedOn)}</span>
                                <span className="text-xs tabular-nums text-content-muted">{shiftTimes(row.original)}</span>
                            </span>
                        ),
                    },
                    {
                        id: 'person',
                        header: t('erp.hrTime.field.person'),
                        accessorFn: (row) => row.employeeName ?? row.employmentNumber,
                        cell: ({ row }) => (
                            <span className="flex flex-col">
                                <span>{row.original.employeeName ?? row.original.employmentNumber}</span>
                                {row.original.employeeName && <span className="text-xs text-content-muted">{row.original.employmentNumber}</span>}
                            </span>
                        ),
                    },
                    {
                        id: 'kind',
                        header: t('erp.hrTime.field.shiftKind'),
                        accessorFn: (row) => row.shiftKind,
                        cell: ({ row }) => t(`erp.hrTime.shiftKind.${row.original.shiftKind}`),
                    },
                    {
                        id: 'status',
                        header: t('erp.hrTime.field.status'),
                        accessorFn: (row) => row.shiftStatus,
                        cell: ({ row }) => (
                            <StatusBadge variant={SHIFT_STATUS_VARIANT[row.original.shiftStatus]} size="sm">
                                {t(`erp.hrTime.shiftStatus.${row.original.shiftStatus}`)}
                            </StatusBadge>
                        ),
                    },
                    {
                        id: 'worked',
                        header: t('erp.hrTime.field.worked'),
                        accessorFn: shiftWorkedMinutes,
                        cell: ({ row }) => <span className="tabular-nums">{duration(shiftWorkedMinutes(row.original))}</span>,
                    },
                    {
                        id: 'overtime',
                        header: t('erp.hrTime.field.overtime'),
                        accessorFn: (row) => row.overtimeMinutes,
                        cell: ({ row }) => (
                            <span className="tabular-nums text-content-muted">
                                {row.original.overtimeMinutes > 0 ? duration(row.original.overtimeMinutes) : t('erp.hrTime.common.none')}
                            </span>
                        ),
                    },
                ]),
            ),
        [t, duration, orderColumns],
    );

    const mayChoose = access.approve || access.manage;
    const noticeBox = notice && (
        <InlineNotice variant={notice.tone} id="hr-shifts-notice">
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
                                <Button variant="secondary" size="sm" onClick={() => setDialog('plan')} id="hr-shifts-plan">
                                    {t('erp.hrTime.shifts.plan')}
                                </Button>
                            )}
                            {access.manage && (
                                <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => setDialog('record')} id="hr-shifts-record">
                                    {t('erp.hrTime.shifts.add')}
                                </Button>
                            )}
                            {dropdown}
                        </>
                    }
                />
                {!shown && noticeBox}
            </ListPageShell.Filters>
            <ListPageShell.Body>
                <DataTable<ShiftView>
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
                    selectionEnabled={mayChoose}
                    selectedRows={mayChoose ? Object.fromEntries([...selected].map((id) => [id, true])) : undefined}
                    onRowSelectionChange={mayChoose ? (next) => setSelected(new Set(next.map((row) => row.original.id))) : undefined}
                    batchActions={
                        mayChoose
                            ? [
                                  ...(access.manage
                                      ? [
                                            {
                                                label: t('erp.hrTime.shifts.confirm'),
                                                icon: <ClipboardCheck className="size-3.5" />,
                                                disabled: busy,
                                                onClick: (chosen: Array<{ original: ShiftView }>) => void confirmShifts(chosen.map((row) => row.original)),
                                            },
                                        ]
                                      : []),
                                  ...(access.approve
                                      ? [
                                            {
                                                label: t('erp.hrTime.shifts.approve'),
                                                icon: <Check className="size-3.5" />,
                                                disabled: busy,
                                                onClick: (chosen: Array<{ original: ShiftView }>) => void approve(chosen.map((row) => row.original)),
                                            },
                                        ]
                                      : []),
                              ]
                            : undefined
                    }
                    columnVisibility={columnVisibility}
                    onColumnVisibilityChange={setColumnVisibility}
                    data-testid="hr-shifts-table"
                    resourceName={(plural) => t(plural ? 'erp.hrTime.shifts.resourcePlural' : 'erp.hrTime.shifts.resourceSingular')}
                    emptyState={
                        <EmptyState
                            size="sm"
                            variant={hasActive ? 'no-results' : 'no-records'}
                            title={t(hasActive ? 'erp.hrTime.shifts.noMatch' : 'erp.hrTime.shifts.noShifts')}
                            description={t(hasActive ? 'erp.hrTime.common.noMatchHint' : 'erp.hrTime.shifts.noShiftsHint')}
                        />
                    }
                />
                <LoadMoreFooter list={list} id="hr-shifts-more" />
            </ListPageShell.Body>
            {shown && (
                <ShiftSheet
                    shift={shown}
                    notice={noticeBox}
                    busy={busy}
                    onApprove={() => approve([shown])}
                    onConfirm={() => confirmShifts([shown])}
                    onCorrect={() => setCorrecting(shown)}
                    onVoid={voidShift}
                    onClose={() => setOpen(null)}
                />
            )}
            {dialog === 'record' && <RecordShiftModal today={today} onClose={() => setDialog(null)} onDone={() => settled(t('erp.hrTime.shifts.recorded'))} />}
            {correcting && (
                <RecordShiftModal today={today} planned={correcting} onClose={() => setCorrecting(null)} onDone={() => settled(t('erp.hrTime.shifts.confirmed'))} />
            )}
            {dialog === 'plan' && <PlanShiftsModal month={month} onClose={() => setDialog(null)} onDone={() => settled(t('erp.hrTime.shifts.planned'))} />}
        </>
    );
}
