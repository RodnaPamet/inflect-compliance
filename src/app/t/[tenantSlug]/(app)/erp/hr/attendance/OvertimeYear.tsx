'use client';

/**
 * The year of overtime, for whoever reads payroll (Inflect Business P32.3):
 * the most the employer may ask for and what allows more than the law's 150
 * hours, the book of overtime, and the totals of the report a person files at
 * the labour inspectorate. Nothing is sent from here. The book holds names and
 * pay, and reading it goes on record, so it is read when somebody asks for it.
 */
import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatMonthYear } from '@inflect/ui/lib/format-date';
import { OVERTIME_YEAR_HOURS, OVERTIME_YEAR_HOURS_MAX } from '@/lib/erp/hr/labour-limits';
import type { OvertimeAgreementsView, OvertimeAgreementView, OvertimeBookRow, OvertimeBookView } from '@/lib/erp/hr/labour-wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { saveBlob } from '@/lib/save-blob';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { Facts } from '../Facts';
import { HrDialog } from '../HrDialog';
import { shiftTimes } from '../_time/time-ui';
import { useDurationText, useHrTimeT } from '../_time/use-hr-time';
import { PAYROLL_PATH, payAmountText } from '../payroll/payroll-ui';
import { useHrSend } from '../use-hr-ui';

const AGREEMENTS = `${PAYROLL_PATH}/overtime-agreements`;
const BOOK = `${PAYROLL_PATH}/overtime-book`;
const STATUS_VARIANT: Readonly<Record<OvertimeAgreementView['status'], StatusBadgeVariant>> = { DRAFT: 'warning', APPROVED: 'success', REJECTED: 'neutral' };
const FILES = [
    { form: 'BOOK_CSV', name: (year: number) => `overtime-book-${year}.csv` },
    { form: 'BOOK_PDF', name: (year: number) => `overtime-book-${year}.pdf` },
    { form: 'REPORT_PDF', name: (year: number) => `overtime-report-${year}.pdf` },
] as const;

export function OvertimeYear({ bookId, month, today, yearHours, onLimitChanged }: {
    bookId: string;
    /** The month on screen: its year is the one shown. */
    month: string;
    today: string;
    yearHours: number;
    onLimitChanged: () => void;
}) {
    const t = useHrTimeT();
    const year = Number(month.slice(0, 4));
    const [openYear, setOpenYear] = useState<number | null>(null);
    return (
        <section className="space-y-default" aria-labelledby="hr-overtime-year-heading" data-testid="hr-overtime-year">
            <div className="space-y-tight">
                <Heading level={2} id="hr-overtime-year-heading">
                    {t('erp.labourLimits.year.heading', { year: String(year) })}
                </Heading>
                <p className="text-sm text-content-muted" id="hr-overtime-year-hours">
                    {t('erp.labourLimits.year.hours', { hours: yearHours })}
                </p>
            </div>
            <Agreements bookId={bookId} year={Number(today.slice(0, 4))} onLimitChanged={onLimitChanged} />
            <Downloads bookId={bookId} year={year} />
            {openYear === year ? (
                <YearBook bookId={bookId} year={year} />
            ) : (
                <Button variant="secondary" size="sm" onClick={() => setOpenYear(year)} id="hr-overtime-book-open">
                    {t('erp.labourLimits.book.open', { year: String(year) })}
                </Button>
            )}
        </section>
    );
}

// ─── The year's limit ─────────────────────────────────────────────────────

function Agreements({ bookId, year, onLimitChanged }: { bookId: string; year: number; onLimitChanged: () => void }) {
    const t = useHrTimeT();
    const { data, error, mutate } = useTenantSWR<OvertimeAgreementsView>(`${AGREEMENTS}?bookId=${bookId}`);
    const [proposing, setProposing] = useState(false);
    const [deciding, setDeciding] = useState<{ id: string; decision: 'APPROVED' | 'REJECTED' } | null>(null);
    const send = useHrSend();
    const unknown = t('erp.hr.common.nameUnknown');
    if (error && !data) return <InlineNotice variant="error">{t('erp.hrTime.common.loadFailed')}</InlineNotice>;
    if (!data) return null;
    const asked = data.agreements.find((a) => a.id === deciding?.id);
    return (
        <div className="space-y-compact">
            {data.agreements.length > 0 && (
                <ul className="divide-y divide-border-subtle" id="hr-overtime-agreements">
                    {data.agreements.map((a) => (
                        <li key={a.id} className="flex flex-wrap items-start justify-between gap-compact py-compact text-sm">
                            <div className="min-w-0 space-y-tight">
                                <p className="flex flex-wrap items-center gap-compact font-medium text-content-default">
                                    {t('erp.labourLimits.agreement.line', { year: String(a.fromYear), hours: a.yearHours })}
                                    <StatusBadge variant={STATUS_VARIANT[a.status]} size="sm">
                                        {t(`erp.labourLimits.agreement.status.${a.status}`)}
                                    </StatusBadge>
                                </p>
                                <p className="break-words text-content-muted">{a.sourceReference}</p>
                                <p className="text-content-muted">
                                    {t('erp.labourLimits.agreement.preparedBy', { name: a.preparedByName ?? unknown, day: formatDate(a.preparedAt) })}
                                    {a.decidedAt && ` ${t(`erp.labourLimits.agreement.decidedBy.${a.status}`, { name: a.decidedByName ?? unknown, day: formatDate(a.decidedAt) })}`}
                                </p>
                            </div>
                            {a.can.decide && (
                                <span className="flex flex-wrap gap-compact">
                                    <Button variant="secondary" size="sm" onClick={() => setDeciding({ id: a.id, decision: 'REJECTED' })} id={`hr-overtime-agreement-${a.agreementNumber}-reject`}>
                                        {t('erp.labourLimits.agreement.reject')}
                                    </Button>
                                    <Button variant="secondary" size="sm" onClick={() => setDeciding({ id: a.id, decision: 'APPROVED' })} id={`hr-overtime-agreement-${a.agreementNumber}-approve`}>
                                        {t('erp.labourLimits.agreement.approve')}
                                    </Button>
                                </span>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {data.can.propose && (
                <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => setProposing(true)} id="hr-overtime-agreement-open">
                    {t('erp.labourLimits.agreement.open')}
                </Button>
            )}
            {proposing && <ProposeAgreement bookId={bookId} year={year} latestNumber={data.latestNumber} onReread={() => void mutate()} onClose={() => setProposing(false)} />}
            {asked && deciding && (
                <HrDialog
                    id="hr-overtime-agreement-decide"
                    title={t(`erp.labourLimits.agreement.decideTitle.${deciding.decision}`)}
                    description={t(`erp.labourLimits.agreement.decideHint.${deciding.decision}`, { year: String(asked.fromYear), hours: asked.yearHours })}
                    submitLabel={t(`erp.labourLimits.agreement.decideSubmit.${deciding.decision}`)}
                    destructive={deciding.decision === 'REJECTED'}
                    blocked={!asked.can.decide}
                    version={asked.version}
                    send={(expectedVersion) => send(`${AGREEMENTS}/${asked.id}/decision`, { expectedVersion, decision: deciding.decision })}
                    onDone={() => {
                        void mutate();
                        onLimitChanged();
                        setDeciding(null);
                    }}
                    onReread={() => void mutate()}
                    onClose={() => setDeciding(null)}
                >
                    <p className="break-words text-sm">{asked.sourceReference}</p>
                </HrDialog>
            )}
        </div>
    );
}

function ProposeAgreement({ bookId, year, latestNumber, onReread, onClose }: { bookId: string; year: number; latestNumber: number; onReread: () => void; onClose: () => void }) {
    const t = useHrTimeT();
    const send = useHrSend();
    const [draft, setDraft] = useState({ fromYear: String(year), yearHours: '', sourceReference: '' });
    const field = (key: keyof typeof draft, over: { numeric?: boolean; max: number; hint?: string }) => (
        <FormField label={t(`erp.labourLimits.agreement.field.${key}`)} required description={over.hint}>
            <Input
                id={`hr-overtime-agreement-${key}`}
                value={draft[key]}
                inputMode={over.numeric ? 'numeric' : undefined}
                maxLength={over.max}
                autoComplete="off"
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
            />
        </FormField>
    );
    return (
        <HrDialog
            id="hr-overtime-agreement"
            title={t('erp.labourLimits.agreement.title')}
            description={t('erp.labourLimits.agreement.description')}
            submitLabel={t('erp.labourLimits.agreement.submit')}
            version={latestNumber}
            send={(expectedNumber) => {
                const fromYear = Number(draft.fromYear);
                const yearHours = Number(draft.yearHours);
                if (!/^20\d\d$/.test(draft.fromYear.trim())) return t('erp.labourLimits.agreement.yearWrong');
                if (!/^\d+$/.test(draft.yearHours.trim()) || yearHours < OVERTIME_YEAR_HOURS || yearHours > OVERTIME_YEAR_HOURS_MAX) return t('erp.labourLimits.agreement.hoursWrong');
                if (draft.sourceReference.trim().length < 3) return t('erp.labourLimits.agreement.sourceMissing');
                return send(AGREEMENTS, { bookId, fromYear, yearHours, sourceReference: draft.sourceReference.trim(), expectedNumber });
            }}
            onDone={() => {
                onReread();
                onClose();
            }}
            onReread={onReread}
            onClose={onClose}
        >
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                {field('fromYear', { numeric: true, max: 4 })}
                {field('yearHours', { numeric: true, max: 3, hint: t('erp.labourLimits.agreement.hoursHint') })}
            </div>
            {field('sourceReference', { max: 500, hint: t('erp.labourLimits.agreement.sourceHint') })}
        </HrDialog>
    );
}

// ─── The book and the report ──────────────────────────────────────────────

function Downloads({ bookId, year }: { bookId: string; year: number }) {
    const t = useHrTimeT();
    const apiUrl = useTenantApiUrl();
    const [busy, setBusy] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    async function download({ form, name }: (typeof FILES)[number]) {
        setBusy(form);
        setFailed(false);
        try {
            const res = await fetch(apiUrl(`${BOOK}/export?bookId=${bookId}&year=${year}&form=${form}`));
            if (res.ok) saveBlob(await res.blob(), name(year));
            else setFailed(true);
        } catch {
            setFailed(true);
        }
        setBusy(null);
    }
    return (
        <div className="space-y-compact">
            <p className="text-sm text-content-muted">{t('erp.labourLimits.book.report', { year: String(year), due: formatDate(`${year + 1}-01-31`) })}</p>
            <div className="flex flex-wrap gap-compact">
                {FILES.map((file) => (
                    <Button key={file.form} variant="secondary" size="sm" onClick={() => void download(file)} disabled={busy !== null} loading={busy === file.form} id={`hr-overtime-download-${file.form}`}>
                        {t(`erp.labourLimits.book.file.${file.form}`)}
                    </Button>
                ))}
            </div>
            {failed && (
                <p className="text-sm text-content-error" role="alert">
                    {t('erp.labourLimits.book.failed')}
                </p>
            )}
        </div>
    );
}

function YearBook({ bookId, year }: { bookId: string; year: number }) {
    const t = useHrTimeT();
    const locale = useLocale();
    const duration = useDurationText();
    // Read once: every reading goes on record, so nothing reads it again behind the page.
    const { data, error } = useTenantSWR<OvertimeBookView>(`${BOOK}?bookId=${bookId}&year=${year}`, { revalidateOnFocus: false, revalidateOnReconnect: false });
    const columns = useMemo(
        () =>
            createColumns<OvertimeBookRow>([
                { id: 'person', header: t('erp.hrTime.field.person'), accessorFn: (r) => r.statutoryName ?? r.employmentNumber },
                {
                    id: 'when',
                    header: t('erp.hrTime.field.when'),
                    accessorFn: (r) => r.startsAt,
                    cell: ({ row: { original: r } }) => (
                        <span className="tabular-nums">
                            {formatDate(r.startsAt)}, {shiftTimes(r)}
                        </span>
                    ),
                },
                { id: 'hours', header: t('erp.hrTime.field.hours'), accessorFn: (r) => r.minutes, cell: ({ row }) => <span className="tabular-nums">{duration(row.original.minutes)}</span> },
                { id: 'dayKind', header: t('erp.labourLimits.book.dayKind'), accessorFn: (r) => t(`erp.labourLimits.book.kind.${r.dayKind}`) },
                {
                    id: 'order',
                    header: t('erp.labourLimits.book.order'),
                    accessorFn: (r) => r.orderNumber ?? '',
                    cell: ({ row: { original: r } }) => (r.orderNumber && r.orderedOn ? t('erp.labourLimits.order', { number: r.orderNumber, day: formatDate(r.orderedOn) }) : <span className="text-content-muted">{t('erp.hrTime.common.notRecorded')}</span>),
                },
                {
                    id: 'paid',
                    header: t('erp.labourLimits.book.paid'),
                    accessorFn: (r) => r.amountMinor ?? -1,
                    cell: ({ row: { original: r } }) => (r.amountMinor === null ? <span className="text-content-muted">{t('erp.labourLimits.book.notPaid')}</span> : <span className="tabular-nums">{payAmountText(r.amountMinor, locale)}</span>),
                },
            ]),
        [t, duration, locale],
    );
    if (error && !data) return <InlineNotice variant="error">{t('erp.hrTime.common.loadFailed')}</InlineNotice>;
    if (!data) return <p className="text-sm text-content-muted">{t('erp.hrTime.common.reading')}</p>;
    const { report } = data;
    const gaps = [
        ...(report.openMonths.length > 0 ? [t('erp.labourLimits.book.openMonths', { months: report.openMonths.map((m) => formatMonthYear(`${m}-01`)).join(', ') })] : []),
        ...(report.withoutOrder > 0 ? [t('erp.labourLimits.book.withoutOrder', { count: report.withoutOrder })] : []),
        ...(report.withoutAmount > 0 ? [t('erp.labourLimits.book.withoutAmount', { count: report.withoutAmount })] : []),
        ...(report.overYearLimit > 0 ? [t('erp.labourLimits.book.overYear', { count: report.overYearLimit, hours: report.yearHours })] : []),
    ];
    return (
        <div className="space-y-default" id="hr-overtime-book">
            <Facts
                items={[
                    { label: t('erp.labourLimits.book.people'), value: report.people },
                    { label: t('erp.labourLimits.book.all'), value: duration(report.minutes) },
                    { label: t('erp.labourLimits.book.kind.WORKING_DAY'), value: duration(report.workingDayMinutes) },
                    { label: t('erp.labourLimits.book.kind.REST_DAY'), value: duration(report.restDayMinutes) },
                    { label: t('erp.labourLimits.book.kind.HOLIDAY'), value: duration(report.holidayMinutes) },
                    { label: t('erp.labourLimits.book.night'), value: duration(report.nightMinutes) },
                ]}
            />
            {gaps.length > 0 && (
                <InlineNotice variant="warning" id="hr-overtime-book-gaps" title={t('erp.labourLimits.book.gaps')}>
                    <ul className="list-disc pl-5">
                        {gaps.map((g) => <li key={g}>{g}</li>)}
                    </ul>
                </InlineNotice>
            )}
            <DataTable<OvertimeBookRow>
                data={[...data.rows]}
                columns={columns}
                getRowId={(r) => r.shiftId}
                selectionEnabled={false}
                data-testid="hr-overtime-book-table"
                resourceName={(plural) => t(plural ? 'erp.labourLimits.book.rowPlural' : 'erp.labourLimits.book.rowSingular')}
                emptyState={<EmptyState size="sm" variant="no-records" title={t('erp.labourLimits.book.empty')} description={t('erp.labourLimits.book.emptyHint')} />}
            />
        </div>
    );
}
