'use client';

/** THE CUT-OFF TESTS OF AN AUDIT (Infleqt Audit 7e): each with its window, how many documents were checked and what was found. */
import { useCallback, useMemo } from 'react';
import Link from 'next/link';
import { CalendarRange, Database, Plus } from 'lucide-react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import type { CutoffTestSummary, CutoffTestsView } from '@/app-layer/usecases/audit-inventory-cutoff';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import { AuditPicker, useAuditChoice } from '../../datasets/_components/AuditPicker';
import { cutoffHref, cutoffTestsHref, cutoffTestsPath, newCutoffHref, standingOfSummary, useCutoffCrumbs, useCutoffWords } from './_components/cutoff-ui';

export function CutoffTestsClient({ tenantSlug, initialAuditId }: { tenantSlug: string; initialAuditId?: string }) {
    const words = useCutoffWords();
    const { t, tCount, tInventory, tData, day, moment, number } = words;
    const push = useGuardedPush();
    const { audits, auditId, choose, error: auditsFailed } = useAuditChoice(initialAuditId, (id) => cutoffTestsHref(tenantSlug, id));
    const { data, error: failed } = useTenantSWR<CutoffTestsView>(auditId ? cutoffTestsPath(auditId) : null, { keepPreviousData: false });
    const error = auditsFailed ?? (data ? undefined : failed);
    const noAudits = audits !== undefined && audits.length === 0;
    const crumbs = useCutoffCrumbs(tenantSlug, auditId ? { id: auditId } : undefined);
    const tests = data?.tests;
    const mayMake = data?.can.make === true;

    const columns = useMemo(
        () =>
            createColumns<CutoffTestSummary>([
                { id: 'name', header: t('list.name'), accessorFn: (r) => r.number, cell: ({ row: { original: r } }) => <TableTitleCell href={cutoffHref(tenantSlug, r.id)}>{words.name(r)}</TableTitleCell> },
                {
                    id: 'window',
                    header: t('list.window'),
                    accessorFn: (r) => r.periodEndOn,
                    cell: ({ row: { original: r } }) => (
                        <span className="block min-w-0 text-content-default wrap-anywhere md:max-w-xs md:whitespace-normal">
                            {t('list.windowText', { end: day(r.periodEndOn), from: day(r.fromOn), to: day(r.toOn) })}
                            <span className="block text-xs text-content-muted">{r.datasetLabel}</span>
                        </span>
                    ),
                },
                {
                    id: 'checked',
                    header: t('list.checked'),
                    accessorFn: (r) => r.checked,
                    cell: ({ row: { original: r } }) => <span className="tabular-nums">{t('list.checkedOf', { checked: number(r.checked), documents: number(r.documents) })}</span>,
                },
                {
                    id: 'found',
                    header: t('list.found'),
                    accessorFn: (r) => r.errors,
                    cell: ({ row: { original: r } }) => (
                        <span className="block min-w-0 tabular-nums md:whitespace-normal">
                            <span className="block text-content-emphasis">{t('list.errors', { count: r.errors })}</span>
                            {r.errors > 0 && <span className="block text-xs text-content-muted">{t('list.net', { amount: words.correction(r.net, r.currency) })}</span>}
                        </span>
                    ),
                },
                {
                    id: 'conclusion',
                    header: tCount('conclusion.title'),
                    accessorFn: (r) => standingOfSummary(r.conclusion).key,
                    cell: ({ row: { original: r } }) => {
                        const { key, variant } = standingOfSummary(r.conclusion);
                        return (
                            <StatusBadge size="sm" variant={r.setAside ? 'neutral' : variant}>
                                {r.setAside ? t('list.setAside') : tCount(`conclusion.state.${key}`)}
                            </StatusBadge>
                        );
                    },
                },
                { id: 'made', header: t('list.made'), meta: { cardHidden: true }, accessorFn: (r) => r.madeAt, cell: ({ row: { original: r } }) => <span className="tabular-nums text-content-muted">{moment(r.madeAt)}</span> },
            ]),
        [t, tCount, words, day, moment, number, tenantSlug],
    );
    const getRowId = useCallback((r: CutoffTestSummary) => r.id, []);

    return (
        <EntityListPage<CutoffTestSummary>
            header={{
                back: { smart: true },
                breadcrumbs: [...crumbs.slice(0, -1), { label: t('title') }],
                title: t('title'),
                description: t('description'),
                actions:
                    mayMake && tests!.length > 0 ? (
                        <Link href={newCutoffHref(tenantSlug, auditId)} className={buttonVariants({ variant: 'primary', size: 'sm' })} id="cutoff-new">
                            <Plus className="size-4 shrink-0" aria-hidden="true" />
                            {t('newAction')}
                        </Link>
                    ) : undefined,
            }}
            kpis={
                noAudits ? undefined : (
                    <div className="space-y-default">
                        <AuditPicker audits={audits} auditId={auditId} onChoose={choose} />
                        {data?.closed && (
                            <p className="text-sm text-content-muted" id="cutoff-tests-closed">
                                {t(data.audit.status === 'CANCELLED' ? 'closed.CANCELLED' : 'closed.COMPLETED')}
                            </p>
                        )}
                    </div>
                )
            }
            table={{
                'data-testid': 'cutoff-tests-table',
                data: tests ?? [],
                columns,
                getRowId,
                onRowClick: (row) => push(cutoffHref(tenantSlug, row.original.id)),
                selectionEnabled: false,
                loading: !noAudits && !error && !tests,
                error: error ? extractMutationError(error, tData('loadFailed')) : undefined,
                resourceName: (plural) => (plural ? t('resourcePlural') : t('resourceSingular')),
                emptyState: noAudits ? (
                    <EmptyState icon={Database} title={tData('list.noAuditsTitle')} description={tInventory('empty.withoutAudits')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
                ) : (
                    <EmptyState
                        icon={CalendarRange}
                        title={t('empty.title')}
                        description={mayMake ? t('empty.text') : data?.closed ? t('empty.closed') : t('empty.read')}
                        primaryAction={mayMake ? { label: t('newAction'), href: newCutoffHref(tenantSlug, auditId) } : undefined}
                    />
                ),
            }}
        />
    );
}
