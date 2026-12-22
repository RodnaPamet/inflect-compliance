'use client';

/**
 * The customers or the suppliers of the company (Inflect Business P19), each
 * with whether the file has an address and a number for it. A row opens its
 * details, to change or, for a reader, to look at.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import type { SaftPartyKind, SaftPartyListItem } from '@/lib/erp/saft/contract';
import { countryLabel, SAFT_PARTY_KINDS_UI, SAFT_ROW_VARIANT, saftPartiesPath, saftPartyKindOf, type SaftPartiesWire } from '@/lib/erp/saft/saft-ui';
import { MoreRows } from './fields';
import { PartyModal } from './PartyModal';
import type { SaftViewProps } from './SaftClient';
import { useSaftDialog } from './use-saft-dialog';
import { useSaftPages } from './use-saft-pages';

const stateOf = (r: SaftPartyListItem) => (r.complete ? 'SET' : 'MISSING');

export function PartiesView({ bookId, filterDefs, strip, header, noBook, kind, onKind }: SaftViewProps & { kind: SaftPartyKind; onKind: (kind: SaftPartyKind) => void }) {
    const t = useTranslations('modules.erp.saft');
    const locale = useLocale();
    const { search, state } = useFilters();
    const list = useSaftPages<SaftPartyListItem, SaftPartiesWire>(bookId ? saftPartiesPath(bookId, kind) : null);
    const { dialog, open, close, done, stale } = useSaftDialog<SaftPartyListItem>(list.reread);
    // The revision the server named in a refusal, by record: see PartyModal.
    const [learned, setLearned] = useState<Readonly<Record<string, number>>>({});
    const term = search.trim().toLowerCase();
    const wanted = state.partyState?.[0];
    const rows = useMemo(
        () => list.items.filter((r) => (!wanted || stateOf(r) === wanted) && (!term || r.legalName.toLowerCase().includes(term))),
        [list.items, wanted, term],
    );
    const columns = useMemo(
        () =>
            createColumns<SaftPartyListItem>([
                { id: 'name', header: t('parties.colName'), accessorFn: (r) => r.legalName, cell: ({ row }) => <span className="font-medium text-content-emphasis">{row.original.legalName}</span> },
                { id: 'country', header: t('parties.colCountry'), accessorFn: (r) => r.countryCode, cell: ({ row }) => countryLabel(row.original.countryCode, locale) },
                {
                    id: 'state',
                    header: t('colState'),
                    accessorFn: stateOf,
                    cell: ({ row }) => <StatusBadge variant={SAFT_ROW_VARIANT[stateOf(row.original)]}>{t(`rowState.${stateOf(row.original)}`)}</StatusBadge>,
                },
            ]),
        [t, locale],
    );
    const narrowed = Boolean(term || wanted);
    const choice = (
        <ToggleGroup
            size="sm"
            ariaLabel={t('parties.kindLabel')}
            selected={kind}
            selectAction={(value) => onKind(saftPartyKindOf(value))}
            options={SAFT_PARTY_KINDS_UI.map((value) => ({ value, id: `erp-saft-parties-${value}`, label: t(`parties.kind.${value}`) }))}
        />
    );
    return (
        <EntityListPage<SaftPartyListItem>
            header={{ ...header, description: t('parties.description') }}
            kpis={
                <div className="space-y-default">
                    {strip}
                    {bookId && choice}
                </div>
            }
            banner={list.failed ? <InlineNotice variant="error">{t('loadFailed')}</InlineNotice> : undefined}
            filters={{ defs: filterDefs, searchId: 'erp-saft-parties-search', searchPlaceholder: t('parties.searchPlaceholder') }}
            {...(!bookId
                ? { body: noBook }
                : {
                      table: {
                          data: rows,
                          columns,
                          loading: list.loading,
                          getRowId: (r: SaftPartyListItem) => r.partyId,
                          selectionEnabled: false,
                          onRowClick: (row: { original: SaftPartyListItem }) => open(row.original),
                          'data-testid': 'erp-saft-parties-table',
                          resourceName: (plural: boolean) => t(plural ? 'parties.resourcePlural' : 'parties.resource'),
                          emptyState: (
                              <EmptyState
                                  icon={BulletList}
                                  title={t(narrowed ? 'emptyMatchingTitle' : `parties.none.${kind}`)}
                                  description={t(narrowed ? 'emptyMatchingDesc' : 'parties.noneDesc')}
                              />
                          ),
                      },
                  })}
            tableFooter={bookId && list.hasMore ? <MoreRows id="erp-saft-parties-more" shown={list.items.length} loading={list.loadingMore} onMore={() => void list.showMore()} /> : undefined}
        >
            {dialog && bookId && (
                <PartyModal
                    key={dialog.partyId}
                    bookId={bookId}
                    kind={kind}
                    party={dialog}
                    learnedRevision={learned[dialog.partyId] ?? 0}
                    onClose={close}
                    onDone={done}
                    onStale={(revision) => {
                        if (revision !== null) setLearned((held) => ({ ...held, [dialog.partyId]: revision }));
                        stale();
                    }}
                />
            )}
        </EntityListPage>
    );
}
