'use client';

/** The employer's log of papers for НОИ: in the order they came, kept five years. Every read goes on record. */
import { useMemo, useState } from 'react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { benefitPath, BENEFITS_PATH, CHANGE_STATE_VARIANT } from '@/lib/erp/benefits/benefits-ui';
import type { BenefitPaperLog, BenefitPaperRow } from '@/lib/erp/benefits/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useHrT } from '../../use-hr-ui';
import { Choice } from '../fields';
import type { EmployerChoice } from '../filter-defs';

/** НОИ may ask for a paper for five years after its own. */
const YEARS = 6;

export function PaperLogClient({ employers, initialBookId, initialYear, thisYear }: { employers: readonly EmployerChoice[]; initialBookId: string | null; initialYear: number; thisYear: number }) {
    const t = useHrT();
    const push = useGuardedPush();
    const tenantHref = useTenantHref();
    const apiUrl = useTenantApiUrl();
    const [bookId, setBookId] = useState(initialBookId);
    const [year, setYear] = useState(initialYear);
    const { data, error, isLoading } = useTenantSWR<BenefitPaperLog>(bookId ? benefitPath.log(bookId, year) : null, { revalidateOnFocus: false, revalidateOnReconnect: false });
    const keep = (key: 'book' | 'year', value: string) => {
        const url = new URL(window.location.href);
        url.searchParams.set(key, value);
        window.history.replaceState(window.history.state, '', url.toString());
    };

    const columns = useMemo(
        () =>
            createColumns<BenefitPaperRow>([
                { id: 'number', header: t('erp.benefits.log.col.number'), accessorFn: (r) => r.logNumber, cell: ({ row }) => <span className="font-medium text-content-default">{row.original.logNumber}</span> },
                { id: 'received', header: t('erp.benefits.log.col.received'), accessorFn: (r) => r.receivedOn, cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.receivedOn)}</span> },
                {
                    id: 'person',
                    header: t('erp.benefits.col.person'),
                    accessorFn: (r) => r.person.name,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="text-content-default">{row.original.person.name || t('erp.hr.common.nameUnknown')}</span>
                            <span className="text-xs text-content-muted">{t(`erp.benefits.log.kind.${row.original.kind}`)}</span>
                        </span>
                    ),
                },
                {
                    id: 'state',
                    header: t('erp.benefits.col.state'),
                    accessorFn: (r) => r.state,
                    cell: ({ row }) => (
                        <StatusBadge variant={CHANGE_STATE_VARIANT[row.original.state]} size="sm">
                            {t(row.original.state === 'WITHDRAWN' ? 'erp.benefits.changes.withdrawn' : `erp.benefits.state.${row.original.state}`)}
                        </StatusBadge>
                    ),
                },
                { id: 'due', header: t('erp.benefits.log.col.due'), accessorFn: (r) => r.dueOn, cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.dueOn)}</span> },
                { id: 'noi', header: t('erp.benefits.log.col.noiNumber'), accessorFn: (r) => r.acceptedReference, cell: ({ row }) => <span className="break-words text-content-muted">{row.original.acceptedReference ?? t('erp.hr.common.none')}</span> },
                { id: 'keep', header: t('erp.benefits.log.col.keepUntil'), accessorFn: (r) => r.keepUntil, cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.keepUntil)}</span> },
            ]),
        [t],
    );

    return (
        <EntityListPage<BenefitPaperRow>
            header={{
                title: t('erp.benefits.log.title'),
                description: t('erp.benefits.log.description'),
                back: { smart: true },
                breadcrumbs: [{ label: t('erp.benefits.title'), href: tenantHref(BENEFITS_PATH) }, { label: t('erp.benefits.log.title') }],
                actions:
                    bookId && data && data.rows.length > 0 && !data.truncated ? (
                        <a href={apiUrl(benefitPath.logFile(bookId, year))} download className={buttonVariants({ variant: 'secondary' })} id="erp-benefit-log-file">
                            {t('erp.benefits.log.download')}
                        </a>
                    ) : undefined,
            }}
            banner={
                <div className="space-y-default">
                    <div className="grid max-w-2xl grid-cols-1 gap-default md:grid-cols-2">
                        {employers.length > 1 && bookId && (
                            <Choice
                                id="erp-benefit-log-book"
                                label={t('erp.benefits.filters.employer')}
                                options={employers.map((e) => ({ value: e.id, label: t('erp.benefits.employerOption', { code: e.code, name: e.name }) }))}
                                value={bookId}
                                onChange={(next) => { keep('book', next); setBookId(next); }}
                            />
                        )}
                        <Choice
                            id="erp-benefit-log-year"
                            label={t('erp.benefits.log.year')}
                            options={Array.from({ length: YEARS }, (_, i) => String(thisYear - i)).map((y) => ({ value: y, label: y }))}
                            value={String(year)}
                            onChange={(next) => { keep('year', next); setYear(Number(next)); }}
                        />
                    </div>
                    {error && !data && (
                        <InlineNotice variant="error" id="erp-benefit-log-error">
                            {t('erp.hr.common.loadFailed')}
                        </InlineNotice>
                    )}
                    {data?.truncated && (
                        <InlineNotice variant="warning" id="erp-benefit-log-cut">
                            {t('erp.benefits.log.truncated', { count: data.rows.length })}
                        </InlineNotice>
                    )}
                </div>
            }
            table={{
                data: data ? [...data.rows] : [],
                columns,
                loading: isLoading && !data,
                getRowId: (r) => `${r.documentId}:${r.kind}:${r.logNumber}:${r.receivedOn}`,
                onRowClick: (row) => push(tenantHref(benefitPath.page(row.original.documentId))),
                selectionEnabled: false,
                'data-testid': 'erp-benefit-log-table',
                resourceName: (plural) => t(plural ? 'erp.benefits.log.resourcePlural' : 'erp.benefits.log.resourceSingular'),
                emptyState: <EmptyState title={t(bookId ? 'erp.benefits.log.empty.title' : 'erp.benefits.mandates.empty.bookTitle')} description={t(bookId ? 'erp.benefits.log.empty.desc' : 'erp.benefits.mandates.empty.bookDesc')} />,
            }}
        />
    );
}
