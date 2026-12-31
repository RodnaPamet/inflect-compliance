'use client';

/**
 * Who may file certificates at НОИ for one employer. A mandate opens what a
 * certificate says, so it is asked for by one person and put in force by
 * another, never by whom it names.
 */
import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { benefitPath, BENEFITS_PATH, MANDATE_STATE_VARIANT } from '@/lib/erp/benefits/benefits-ui';
import type { NoiMandateView } from '@/lib/erp/benefits/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useHrT } from '../../use-hr-ui';
import { Choice } from '../fields';
import type { EmployerChoice } from '../filter-defs';
import { MandateModal } from './MandateModal';
import { MandateSheet } from './MandateSheet';

interface Props {
    employers: readonly EmployerChoice[];
    initialBookId: string | null;
    viewerId: string;
    today: string;
}

export function MandatesClient({ employers, initialBookId, viewerId, today }: Props) {
    const t = useHrT();
    const tenantHref = useTenantHref();
    const [bookId, setBookId] = useState(initialBookId);
    const [asking, setAsking] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    const { data, error, isLoading, mutate } = useTenantSWR<{ rows: NoiMandateView[]; canRequest: boolean }>(bookId ? benefitPath.mandates(bookId) : null);
    const inHand = data?.rows.find((m) => m.id === openId) ?? null;
    const choose = (next: string) => {
        const url = new URL(window.location.href);
        url.searchParams.set('book', next);
        window.history.replaceState(window.history.state, '', url.toString());
        setBookId(next);
    };

    const columns = useMemo(
        () =>
            createColumns<NoiMandateView>([
                {
                    id: 'signer',
                    header: t('erp.benefits.mandates.col.signer'),
                    accessorFn: (m) => m.signerName,
                    cell: ({ row }) => <span className="font-medium text-content-default">{row.original.signerName || t('erp.hr.common.nameUnknown')}</span>,
                },
                {
                    id: 'state',
                    header: t('erp.benefits.mandates.col.state'),
                    accessorFn: (m) => m.state,
                    cell: ({ row }) => (
                        <StatusBadge variant={MANDATE_STATE_VARIANT[row.original.state]} size="sm">
                            {t(`erp.benefits.mandates.state.${row.original.state}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'validity',
                    header: t('erp.benefits.mandates.col.validity'),
                    accessorFn: (m) => m.validFrom,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{validityText(t, row.original)}</span>,
                },
                {
                    id: 'evidence',
                    header: t('erp.benefits.mandates.col.evidence'),
                    accessorFn: (m) => m.evidenceReference,
                    cell: ({ row }) => <span className="break-words text-content-muted">{row.original.evidenceReference}</span>,
                },
            ]),
        [t],
    );

    return (
        <EntityListPage<NoiMandateView>
            header={{
                title: t('erp.benefits.mandates.title'),
                description: t('erp.benefits.mandates.description'),
                back: { smart: true },
                breadcrumbs: [{ label: t('erp.benefits.title'), href: tenantHref(BENEFITS_PATH) }, { label: t('erp.benefits.mandates.title') }],
                actions: data?.canRequest ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setAsking(true)} id="erp-noi-mandate-ask">
                        {t('erp.benefits.mandates.mandate')}
                    </Button>
                ) : undefined,
            }}
            banner={
                <div className="space-y-default">
                    {employers.length > 1 && bookId && (
                        <div className="max-w-md">
                            <Choice
                                id="erp-noi-mandates-book"
                                label={t('erp.benefits.filters.employer')}
                                options={employers.map((e) => ({ value: e.id, label: t('erp.benefits.employerOption', { code: e.code, name: e.name }) }))}
                                value={bookId}
                                onChange={choose}
                            />
                        </div>
                    )}
                    {error && !data && (
                        <InlineNotice variant="error" id="erp-noi-mandates-error">
                            {t('erp.hr.common.loadFailed')}
                        </InlineNotice>
                    )}
                </div>
            }
            table={{
                data: data?.rows ?? [],
                columns,
                loading: isLoading && !data,
                getRowId: (m) => m.id,
                onRowClick: (row) => setOpenId(row.original.id),
                selectionEnabled: false,
                'data-testid': 'erp-noi-mandates-table',
                resourceName: (plural) => t(plural ? 'erp.benefits.mandates.resourcePlural' : 'erp.benefits.mandates.resourceSingular'),
                emptyState: <EmptyState title={t(bookId ? 'erp.benefits.mandates.empty.title' : 'erp.benefits.mandates.empty.bookTitle')} description={t(bookId ? 'erp.benefits.mandates.empty.desc' : 'erp.benefits.mandates.empty.bookDesc')} />,
            }}
        >
            {asking && bookId && (
                <MandateModal
                    bookId={bookId}
                    today={today}
                    onClose={() => setAsking(false)}
                    onReread={() => void mutate()}
                    onDone={() => {
                        setAsking(false);
                        void mutate();
                    }}
                />
            )}
            {inHand && <MandateSheet mandate={inHand} viewerId={viewerId} onClose={() => setOpenId(null)} onChanged={() => void mutate()} />}
        </EntityListPage>
    );
}

/** From which day to which, or with no end. */
export function validityText(t: ReturnType<typeof useHrT>, m: Pick<NoiMandateView, 'validFrom' | 'validTo'>): string {
    const from = formatDate(m.validFrom);
    return m.validTo ? t('erp.benefits.mandates.fromTo', { from, to: formatDate(m.validTo) }) : t('erp.benefits.mandates.fromOn', { from });
}
