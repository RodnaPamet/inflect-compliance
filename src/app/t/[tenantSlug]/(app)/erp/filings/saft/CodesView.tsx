'use client';

/**
 * The company's own codes beside НАП's (Inflect Business P19): accounts, VAT
 * treatments, goods and services, units and asset classes. A code with no
 * match keeps the file from being prepared. A suggestion is only that: a
 * person applies it, one at a time or a list they have looked at.
 */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import type { SaftMappingKind, SaftMappingRow } from '@/lib/erp/saft/contract';
import { mappingStateOf, SAFT_KINDS_UI, SAFT_ROW_VARIANT, saftKindOf, saftMappingsPath, type SaftMappingsWire } from '@/lib/erp/saft/saft-ui';
import { ApplySuggestionsModal } from './ApplySuggestionsModal';
import { CodeModal } from './CodeModal';
import { MoreRows } from './fields';
import type { SaftViewProps } from './SaftClient';
import { useCodeWords } from './use-code-words';
import { useSaftDialog } from './use-saft-dialog';
import { useSaftPages } from './use-saft-pages';

type Dialog = { form: 'code'; row: SaftMappingRow } | { form: 'suggestions'; rows: SaftMappingRow[] };

export function CodesView({ bookId, filterDefs, strip, header, noBook, kind, onKind }: SaftViewProps & { kind: SaftMappingKind; onKind: (kind: SaftMappingKind) => void }) {
    const t = useTranslations('modules.erp.saft');
    const { ownWords, targetWords } = useCodeWords(kind);
    const { search, state } = useFilters();
    const list = useSaftPages<SaftMappingRow, SaftMappingsWire>(bookId ? saftMappingsPath(bookId, kind) : null);
    const { dialog, open, close, done, stale } = useSaftDialog<Dialog>(list.reread);
    const canEdit = Boolean(list.first?.can.edit);
    const term = search.trim().toLowerCase();
    const wanted = state.codeState?.[0];
    const rows = useMemo(
        () =>
            list.items.filter(
                (r) =>
                    (!wanted || mappingStateOf(r) === wanted) &&
                    (!term || `${r.sourceKey} ${ownWords(r)} ${r.targetCode ? targetWords(r.targetCode, r.targetName) : ''}`.toLowerCase().includes(term)),
            ),
        [list.items, wanted, term, ownWords, targetWords],
    );
    const suggested = useMemo(() => rows.filter((r) => mappingStateOf(r) === 'SUGGESTED'), [rows]);

    const columns = useMemo(
        () =>
            createColumns<SaftMappingRow>([
                {
                    id: 'own',
                    header: t(`codes.colOwn.${kind}`),
                    accessorFn: (r) => r.sourceKey,
                    cell: ({ row }) => (
                        <span className="block whitespace-normal text-content-emphasis">
                            {kind !== 'VAT_TREATMENT' && <span className="font-mono">{row.original.sourceKey} </span>}
                            {ownWords(row.original)}
                        </span>
                    ),
                },
                {
                    id: 'target',
                    header: t('codes.colTarget'),
                    accessorFn: (r) => r.targetCode ?? '',
                    cell: ({ row }) => {
                        const { targetCode, targetName, suggestion } = row.original;
                        if (targetCode !== null) return <span className="block whitespace-normal">{targetWords(targetCode, targetName)}</span>;
                        if (!suggestion) return <span className="text-content-muted">—</span>;
                        return <span className="block whitespace-normal text-content-muted">{t('codes.suggested', { target: targetWords(suggestion.targetCode, suggestion.targetName) })}</span>;
                    },
                },
                {
                    id: 'state',
                    header: t('colState'),
                    accessorFn: mappingStateOf,
                    cell: ({ row }) => <StatusBadge variant={SAFT_ROW_VARIANT[mappingStateOf(row.original)]}>{t(`rowState.${mappingStateOf(row.original)}`)}</StatusBadge>,
                },
            ]),
        [t, kind, ownWords, targetWords],
    );
    const narrowed = Boolean(term || wanted);
    return (
        <EntityListPage<SaftMappingRow>
            header={{
                ...header,
                description: t('codes.description'),
                actions:
                    canEdit && suggested.length > 0 ? (
                        <Button variant="primary" onClick={() => open({ form: 'suggestions', rows: suggested })} id="erp-saft-codes-apply">
                            {t('codes.apply')}
                        </Button>
                    ) : undefined,
            }}
            kpis={
                <div className="space-y-default">
                    {strip}
                    {bookId && (
                        <ToggleGroup
                            size="sm"
                            ariaLabel={t('codes.kindLabel')}
                            selected={kind}
                            selectAction={(value) => onKind(saftKindOf(value))}
                            options={SAFT_KINDS_UI.map((value) => ({ value, id: `erp-saft-codes-${value}`, label: t(`kind.${value}`) }))}
                        />
                    )}
                </div>
            }
            banner={list.failed ? <InlineNotice variant="error">{t('loadFailed')}</InlineNotice> : undefined}
            filters={{ defs: filterDefs, searchId: 'erp-saft-codes-search', searchPlaceholder: t('codes.searchPlaceholder') }}
            {...(!bookId
                ? { body: noBook }
                : {
                      table: {
                          data: rows,
                          columns,
                          loading: list.loading,
                          getRowId: (r: SaftMappingRow) => r.sourceKey,
                          selectionEnabled: false,
                          onRowClick: canEdit ? (row: { original: SaftMappingRow }) => open({ form: 'code', row: row.original }) : undefined,
                          'data-testid': 'erp-saft-codes-table',
                          resourceName: (plural: boolean) => t(plural ? 'codes.resourcePlural' : 'codes.resource'),
                          emptyState: (
                              <EmptyState
                                  icon={BulletList}
                                  title={t(narrowed ? 'emptyMatchingTitle' : `codes.none.${kind}`)}
                                  description={t(narrowed ? 'emptyMatchingDesc' : 'codes.noneDesc')}
                              />
                          ),
                      },
                  })}
            tableFooter={bookId && list.hasMore ? <MoreRows id="erp-saft-codes-more" shown={list.items.length} loading={list.loadingMore} onMore={() => void list.showMore()} /> : undefined}
        >
            {dialog?.form === 'code' && bookId && <CodeModal key={dialog.row.sourceKey} bookId={bookId} kind={kind} row={dialog.row} onClose={close} onDone={done} onStale={stale} />}
            {dialog?.form === 'suggestions' && bookId && <ApplySuggestionsModal bookId={bookId} kind={kind} rows={dialog.rows} onClose={close} onDone={done} onStale={stale} />}
        </EntityListPage>
    );
}
