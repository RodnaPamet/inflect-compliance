'use client';

/**
 * The month's documents and how each is reported (Inflect Business P17). A
 * row opens the decision for that document, unless one already waits for a
 * second person; "Record" adds what no document of the book stands for.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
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
import { numberStandsOpen, TAX_DOCUMENT_STATE_VARIANT, taxDocumentStateOf, taxMoney, type TaxSourceRow } from '@/lib/erp/tax-ui';
import { ClassifyModal } from './ClassifyModal';
import { ManualRecordModal } from './ManualRecordModal';
import type { TaxViewProps } from './TaxClient';

export function DocumentsView({ scope, periods, filterDefs, strip, notice, rules, sources, sourcesLoading, refresh }: TaxViewProps) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const toast = useToast();
    const { state, search } = useFilters();
    const [classifying, setClassifying] = useState<TaxSourceRow | null>(null);
    const [recording, setRecording] = useState(false);

    const asked = state.state?.[0];
    const term = search.trim().toLowerCase();
    const all = sources?.rows;
    const rows = useMemo(
        () =>
            (all ?? []).filter(
                (r) =>
                    (!asked || taxDocumentStateOf(r) === asked) &&
                    (!term || r.documentNumber.toLowerCase().includes(term) || r.counterparty.legalName.toLowerCase().includes(term)),
            ),
        [all, asked, term],
    );
    const mayClassify = Boolean(sources?.can.classify && rules);
    const opens = (r: TaxSourceRow) => mayClassify && !r.heldEntryId;

    const columns = useMemo(
        () =>
            createColumns<TaxSourceRow>([
                {
                    id: 'number',
                    header: t('erp.tax.documents.colNumber'),
                    accessorFn: (r) => r.documentNumber,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="font-mono text-content-emphasis">{row.original.documentNumber}</span>
                            <span className="text-xs text-content-muted">
                                {t(`erp.tax.register.${row.original.register}`)} · {t(`erp.tax.documentCode.${row.original.documentCode}`)}
                            </span>
                        </span>
                    ),
                },
                {
                    id: 'day',
                    header: t('erp.tax.documents.colDay'),
                    accessorFn: (r) => r.documentDay,
                    cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.documentDay)}</span>,
                },
                {
                    id: 'counterparty',
                    header: t('erp.tax.documents.colCounterparty'),
                    accessorFn: (r) => r.counterparty.legalName,
                    cell: ({ row }) => <span className="line-clamp-2 max-w-48 whitespace-normal">{row.original.counterparty.legalName}</span>,
                },
                {
                    id: 'net',
                    header: t('erp.tax.documents.colNet'),
                    accessorFn: (r) => r.netMinor * r.sign,
                    cell: ({ row }) => (
                        <span className="flex flex-col whitespace-nowrap tabular-nums">
                            <span>{taxMoney(row.original.netMinor * row.original.sign, row.original.currency, locale)}</span>
                            {row.original.sentIn && (
                                <span className="text-xs text-content-muted">
                                    {t('erp.tax.documents.sentIn', {
                                        amount: taxMoney(row.original.sentIn.netMinor * row.original.sign, row.original.sentIn.currency, locale),
                                        rate: row.original.sentIn.eurRate,
                                    })}
                                </span>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'vat',
                    header: t('erp.tax.documents.colVat'),
                    accessorFn: (r) => r.vatMinor * r.sign,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums">{taxMoney(row.original.vatMinor * row.original.sign, row.original.currency, locale)}</span>
                    ),
                },
                {
                    id: 'suggestion',
                    header: t('erp.tax.documents.colSuggestion'),
                    accessorFn: (r) => r.suggestions[0] ?? '',
                    cell: ({ row }) => {
                        const codes = [...new Set(row.original.suggestions.filter((c): c is string => c !== null))];
                        return (
                            <span className="block max-w-48 whitespace-normal">
                                <span className="line-clamp-2 text-content-muted">
                                    {codes.length > 0 ? codes.map((c) => t(`erp.tax.code.${c}`)).join(', ') : t('erp.tax.documents.suggestsNothing')}
                                </span>
                                {numberStandsOpen(row.original) && <span className="text-xs text-content-warning">{t('erp.tax.number.openInList')}</span>}
                            </span>
                        );
                    },
                },
                {
                    id: 'state',
                    header: t('erp.tax.documents.colState'),
                    accessorFn: (r) => taxDocumentStateOf(r),
                    cell: ({ row }) => {
                        const at = taxDocumentStateOf(row.original);
                        const entry = row.original.entry;
                        const why =
                            at === 'BLOCKED' && entry?.blockCode
                                ? t(`erp.tax.block.${entry.blockCode}`)
                                : at === 'EXCLUDED' && entry?.exclusionCode
                                  ? t(`erp.tax.exclusion.${entry.exclusionCode}`)
                                  : at === 'INCLUDED' && entry && entry.periodCode !== row.original.naturalPeriodCode
                                    ? t('erp.tax.documents.reportedIn', { period: entry.periodCode })
                                    : null;
                        return (
                            <span className="flex flex-wrap items-center gap-tight">
                                <StatusBadge variant={TAX_DOCUMENT_STATE_VARIANT[at]}>{t(`erp.tax.documentState.${at}`)}</StatusBadge>
                                {why && <span className="text-xs text-content-muted">{why}</span>}
                            </span>
                        );
                    },
                },
                {
                    id: 'classify',
                    header: '',
                    cell: ({ row }) =>
                        opens(row.original) ? (
                            <Button
                                variant="ghost"
                                size="sm"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setClassifying(row.original);
                                }}
                                aria-label={t('erp.tax.documents.classifyAria', { number: row.original.documentNumber })}
                                id={`erp-tax-classify-${row.original.sourceId}`}
                            >
                                {t('erp.tax.documents.classify')}
                            </Button>
                        ) : null,
                },
            ]),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- opens is derived from mayClassify
        [t, locale, mayClassify],
    );

    const empty = !scope
        ? { title: t('erp.tax.noPeriods'), description: t('erp.tax.noPeriodsDesc') }
        : (all?.length ?? 0) > 0
          ? { title: t('erp.tax.documents.emptyMatchingTitle'), description: t('erp.tax.emptyMatchingDesc') }
          : { title: t('erp.tax.documents.noDocuments'), description: t('erp.tax.documents.noDocumentsDesc') };

    return (
        <EntityListPage<TaxSourceRow>
            header={{
                title: t('erp.tax.title'),
                description: t('erp.tax.description'),
                actions:
                    scope && mayClassify ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => setRecording(true)} id="erp-tax-record-new">
                            {t('erp.tax.documents.newRecord')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs, searchId: 'erp-tax-search', searchPlaceholder: t('erp.tax.documents.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: sourcesLoading && !sources,
                getRowId: (r) => `${r.sourceKind}:${r.sourceId}`,
                selectionEnabled: false,
                onRowClick: (row) => {
                    if (opens(row.original)) setClassifying(row.original);
                },
                'data-testid': 'erp-tax-documents-table',
                resourceName: (plural) => (plural ? t('erp.tax.documents.resourcePlural') : t('erp.tax.documents.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
        >
            {classifying && scope && rules && (
                <ClassifyModal
                    bookId={scope.bookId}
                    periodCode={scope.periodCode}
                    periods={periods}
                    rules={rules}
                    source={classifying}
                    onClose={() => setClassifying(null)}
                    onDone={(status) => {
                        setClassifying(null);
                        toast.success(t(`erp.tax.recorded.${status}`));
                        refresh();
                    }}
                />
            )}
            {recording && scope && (
                <ManualRecordModal
                    scope={scope}
                    onClose={() => setRecording(false)}
                    onDone={(status) => {
                        setRecording(false);
                        toast.success(t(`erp.tax.recorded.${status}`));
                        refresh();
                    }}
                />
            )}
        </EntityListPage>
    );
}
