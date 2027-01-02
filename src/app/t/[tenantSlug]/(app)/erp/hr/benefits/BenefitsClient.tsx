'use client';

/**
 * Sick notes and benefit applications (Inflect Business P24.2): who handed
 * over what, until when НОИ has to hear about it, and what comes next. What a
 * note says is on its own page.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { benefitPath, DOCUMENT_STATE_VARIANT, MANDATES_PATH, nextDeadlineOf, nextStepOf, PAPER_LOG_PATH } from '@/lib/erp/benefits/benefits-ui';
import type { BenefitDocumentRow } from '@/lib/erp/benefits/wire';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';
import { LoadMoreFooter } from '../_time/TimeBits';
import { DeadlineCell } from '../DeadlineCell';
import { useHrT } from '../use-hr-ui';
import { DocumentModal } from './DocumentModal';
import { BENEFIT_FILTER_KEYS, buildBenefitFilters, type EmployerChoice } from './filter-defs';
import { useBenefitDocuments } from './use-benefits';

interface Props {
    employers: readonly EmployerChoice[];
    canRecord: boolean;
    initialFilters: Record<string, string>;
    today: string;
}

export function BenefitsClient(props: Props) {
    const t = useHrT();
    const tGroup = useTranslations('common.filterGroups');
    const filters = useMemo(() => buildBenefitFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), props.employers), [t, tGroup, props.employers]);
    const filterCtx = useFilterContext(filters, [...BENEFIT_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <BenefitsInner {...props} filters={filters} />
        </FilterProvider>
    );
}

function BenefitsInner({ canRecord, today, filters }: Props & { filters: ReturnType<typeof buildBenefitFilters> }) {
    const t = useHrT();
    const push = useGuardedPush();
    const tenantHref = useTenantHref();
    const { state } = useFilters();
    const openOnly = state.open?.[0] === 'true';
    const list = useBenefitDocuments({ bookId: state.employer?.[0], openOnly });
    const [recording, setRecording] = useState(false);
    const filtered = openOnly || Boolean(state.employer?.length);
    const open = useCallback((id: string) => push(tenantHref(benefitPath.page(id))), [push, tenantHref]);

    const columns = useMemo(
        () =>
            createColumns<BenefitDocumentRow>([
                {
                    id: 'person',
                    header: t('erp.benefits.col.person'),
                    accessorFn: (r) => r.person.name,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="font-medium text-content-default">{row.original.person.name || t('erp.hr.common.nameUnknown')}</span>
                            <span className="text-xs tabular-nums text-content-muted">{row.original.person.employmentNumber}</span>
                        </span>
                    ),
                },
                {
                    id: 'kind',
                    header: t('erp.benefits.col.kind'),
                    accessorFn: (r) => r.documentKind,
                    cell: ({ row }) => <span className="text-content-default">{t(`erp.benefits.kind.${row.original.documentKind}`)}</span>,
                },
                {
                    id: 'state',
                    header: t('erp.benefits.col.state'),
                    accessorFn: (r) => r.state,
                    cell: ({ row }) => (
                        <StatusBadge variant={DOCUMENT_STATE_VARIANT[row.original.state]} size="sm">
                            {t(`erp.benefits.state.${row.original.state}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'presented',
                    header: t('erp.benefits.col.presentedOn'),
                    accessorFn: (r) => r.presentedOn,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.presentedOn)}</span>,
                },
                {
                    id: 'fileBy',
                    header: t('erp.benefits.col.fileBy'),
                    accessorFn: (r) => r.fileBy,
                    cell: ({ row }) => {
                        const r = row.original;
                        const deadline = nextDeadlineOf(r, today);
                        if (deadline === null) return <span className="text-content-muted">{t('erp.benefits.noDeadline')}</span>;
                        return (
                            <span className="flex flex-col">
                                <DeadlineCell dueOn={deadline.on} state={deadline.state} />
                                {deadline.ofChange && <span className="text-xs text-content-muted">{t('erp.benefits.changeDue')}</span>}
                                {!deadline.ofChange && r.dueOn !== r.fileBy && <span className="text-xs text-content-muted">{t('erp.benefits.legalDay', { date: formatDate(r.dueOn) })}</span>}
                            </span>
                        );
                    },
                },
                {
                    id: 'next',
                    header: t('erp.benefits.col.next'),
                    accessorFn: (r) => nextStepOf(r),
                    cell: ({ row }) => <span className="text-content-muted">{t(`erp.benefits.nextStep.${nextStepOf(row.original)}`)}</span>,
                },
            ]),
        [t, today],
    );

    return (
        <EntityListPage<BenefitDocumentRow>
            header={{
                title: t('erp.benefits.title'),
                description: t('erp.benefits.description'),
                actions: (
                    <>
                        <OverflowAction label={t('erp.benefits.mandates.title')} href={tenantHref(MANDATES_PATH)}>
                            <Link href={tenantHref(MANDATES_PATH)} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="erp-benefits-mandates">
                                {t('erp.benefits.mandates.title')}
                            </Link>
                        </OverflowAction>
                        <OverflowAction label={t('erp.benefits.log.title')} href={tenantHref(PAPER_LOG_PATH)}>
                            <Link href={tenantHref(PAPER_LOG_PATH)} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="erp-benefits-log">
                                {t('erp.benefits.log.title')}
                            </Link>
                        </OverflowAction>
                        {canRecord && (
                            <PrimaryAction>
                                <Button variant="primary" icon={<Plus />} onClick={() => setRecording(true)} id="erp-benefits-record">
                                    {t('erp.benefits.document')}
                                </Button>
                            </PrimaryAction>
                        )}
                    </>
                ),
            }}
            filters={{ defs: filters }}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-benefits-error">
                        {t('erp.hr.common.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                onRowClick: (row) => open(row.original.id),
                selectionEnabled: false,
                'data-testid': 'erp-benefits-table',
                resourceName: (plural) => t(plural ? 'erp.benefits.resourcePlural' : 'erp.benefits.resourceSingular'),
                emptyState: (
                    <EmptyState
                        title={t(filtered ? 'erp.benefits.empty.matchingTitle' : 'erp.benefits.empty.title')}
                        description={t(filtered ? 'erp.benefits.empty.matchingDesc' : 'erp.benefits.empty.desc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-benefits-more" />}
        >
            {recording && <DocumentModal document={null} today={today} onClose={() => setRecording(false)} onReread={list.reload} onDone={(id) => open(id)} />}
        </EntityListPage>
    );
}
