'use client';

/**
 * The certificates of finished trial months a book has taken (Inflect Business
 * P27.2). They are made in a rehearsal workspace and taken here, in the
 * company's own, where going live asks for them.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { CertificateRow, CertificatesWire } from '@/lib/erp/cutover/parallel-ui';
import type { ParallelViewProps } from './ParallelClient';
import { TakeCertificateModal } from './TakeCertificateModal';

export function CertificatesView({ bookId, rehearsal, archived, loading, filterDefs, strip, notice, refresh, data }: ParallelViewProps & { data: CertificatesWire | null }) {
    const t = useTranslations('modules');
    const toast = useToast();
    const { search } = useFilters();
    const [taking, setTaking] = useState(false);
    const term = search.trim();
    const rows = useMemo(() => (data?.certificates ?? []).filter((c) => !term || c.periodCode.includes(term)), [data, term]);

    const columns = useMemo(
        () =>
            createColumns<CertificateRow>([
                {
                    id: 'month',
                    header: t('erp.parallel.months.colMonth'),
                    accessorFn: (r) => r.periodCode,
                    cell: ({ row }) => <span className="font-medium tabular-nums text-content-emphasis">{row.original.periodCode}</span>,
                },
                {
                    id: 'covers',
                    header: t('erp.parallel.certificates.colCovers'),
                    cell: ({ row }) => <span className="text-content-muted">{row.original.scope.map((k) => t(`erp.parallel.kind.${k}`)).join(', ')}</span>,
                },
                {
                    id: 'signed',
                    header: t('erp.parallel.certificates.colSigned'),
                    accessorFn: (r) => r.signedAt,
                    cell: ({ row }) => (
                        <span className="inline-flex flex-wrap items-center gap-tight text-content-muted">
                            <span className="whitespace-nowrap">{formatDate(row.original.signedAt)}</span>
                            {row.original.approvedAlone && <StatusBadge variant="neutral">{t('erp.parallel.onePerson')}</StatusBadge>}
                        </span>
                    ),
                },
                {
                    id: 'taken',
                    header: t('erp.parallel.certificates.colTaken'),
                    accessorFn: (r) => r.takenAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.takenAt)}</span>,
                },
            ]),
        [t],
    );
    const empty = !bookId
        ? { title: t('erp.parallel.noBooks'), description: t(rehearsal ? 'erp.parallel.bookNeeded.rehearsal' : 'erp.parallel.bookNeeded.real') }
        : term
          ? { title: t('erp.parallel.certificates.noMatch'), description: t('erp.parallel.noMatchDesc') }
          : { title: t('erp.parallel.certificates.noneTaken'), description: t(rehearsal ? 'erp.parallel.certificates.rehearsalDesc' : 'erp.parallel.certificates.noneTakenDesc') };

    return (
        <EntityListPage<CertificateRow>
            header={{
                back: { smart: true },
                title: t('erp.parallel.title'),
                description: t('erp.parallel.description'),
                actions:
                    data?.can.take && !archived ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => setTaking(true)} id="erp-parallel-take">
                            {t('erp.parallel.certificates.new')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs, searchId: 'erp-parallel-certificates-search', searchPlaceholder: t('erp.parallel.certificates.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading,
                getRowId: (r) => r.certificateId,
                selectionEnabled: false,
                'data-testid': 'erp-parallel-certificates-table',
                resourceName: (plural) => t(plural ? 'erp.parallel.certificates.resourcePlural' : 'erp.parallel.certificates.resourceSingular'),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
        >
            {taking && bookId && (
                <TakeCertificateModal
                    bookId={bookId}
                    onClose={() => setTaking(false)}
                    onDone={(replayed) => {
                        setTaking(false);
                        toast.success(t(replayed ? 'erp.parallel.take.already' : 'erp.parallel.take.done'));
                        refresh();
                    }}
                />
            )}
        </EntityListPage>
    );
}
