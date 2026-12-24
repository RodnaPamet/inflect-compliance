'use client';

/**
 * The records of a set, a kind and a state at a time (Inflect Business
 * P27.1): what each is, where it stands and why one is held. A held record is
 * put right in ERP and brought over again, or set aside here.
 */
import { useEffect, useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { MIGRATION_KINDS, type MigrationKind } from '@/lib/erp/cutover/migration';
import {
    MIGRATION_ROW_STATUSES,
    MIGRATION_ROW_VARIANT,
    migrationMoney,
    migrationOutcomeKey,
    migrationRowsPath,
    migrationRowSummary,
    migrationStamp,
    type MigrationPackWire,
    type MigrationRowsWire,
    type MigrationRowWire,
} from '@/lib/erp/cutover/migration-ui';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { SelectField } from '../../_shared/SelectField';
import { useErpT } from '../../_shared/use-erp-ui';
import type { PackActs } from './PackClient';
import { SetAsideModal } from './SetAsideModal';

export function PackRows({ pack, acts }: { pack: MigrationPackWire; acts: PackActs }) {
    const t = useErpT();
    const kinds = MIGRATION_KINDS.filter((k) => pack.parts.some((p) => p.rowKind === k && p.rowCount > 0));
    const firstHeld = kinds.find((k) => pack.parts.some((p) => p.rowKind === k && p.held > 0));
    const [chosen, setChosen] = useState<string>('');
    const [status, setStatus] = useState<string>(firstHeld ? 'HELD' : '');
    const kind = kinds.find((k) => k === chosen) ?? firstHeld ?? kinds[0];
    if (!pack.can.readRows) return <InlineNotice variant="info" id="erp-migration-rows-notice">{t('erp.migration.rows.notAllowed')}</InlineNotice>;
    if (!kind) return <EmptyState icon={BulletList} title={t('erp.migration.empty.noKinds')} description={t('erp.migration.empty.noKindsDesc')} />;
    return (
        <div className="space-y-default">
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2 lg:max-w-2xl">
                <SelectField id="erp-migration-rows-kind" label={t('erp.migration.rows.kind')} value={kind} options={kinds.map((k) => ({ value: k, label: t(`erp.migration.kind.${k}`) }))} onChange={(k) => k && setChosen(k)} />
                <SelectField
                    id="erp-migration-rows-status" label={t('erp.migration.rows.status')} value={status} onChange={setStatus}
                    options={[{ value: '', label: t('erp.migration.rows.anyStatus') }, ...MIGRATION_ROW_STATUSES.map((s) => ({ value: s, label: t(`erp.migration.rowStatus.${s}`) }))]}
                />
            </div>
            <RowsTable key={`${kind}:${status}:${migrationStamp(pack)}`} pack={pack} kind={kind} status={status} acts={acts} />
        </div>
    );
}

function RowsTable({ pack, kind, status, acts }: { pack: MigrationPackWire; kind: MigrationKind; status: string; acts: PackActs }) {
    const t = useErpT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const query = { rowKind: kind, rowStatus: status || undefined };
    const read = useTenantSWR<MigrationRowsWire>(migrationRowsPath(pack.id, query));
    const { mutate } = read;
    useEffect(() => void mutate(), [mutate]);
    const [later, setLater] = useState<MigrationRowsWire[]>([]);
    const [more, setMore] = useState<'idle' | 'loading' | 'failed'>('idle');
    const [setting, setSetting] = useState<MigrationRowWire | null>(null);
    const rows = useMemo(() => [...(read.data?.rows ?? []), ...later.flatMap((p) => p.rows)], [read.data, later]);
    const last = later.at(-1) ?? read.data;
    const next = last?.nextAfterLine ?? null;
    const mayLeave = pack.can.setAsideKinds.includes(kind);

    async function loadMore() {
        if (next === null) return;
        setMore('loading');
        try {
            const page = await apiGet<MigrationRowsWire>(apiUrl(migrationRowsPath(pack.id, { ...query, afterLine: next })));
            setLater((pages) => [...pages, page]);
            setMore('idle');
        } catch {
            setMore('failed');
        }
    }

    const columns = useMemo(
        () =>
            createColumns<MigrationRowWire>([
                { id: 'line', header: t('erp.migration.col.line'), accessorFn: (r) => r.lineNo, cell: ({ row }) => <span className="tabular-nums">{row.original.lineNo}</span> },
                {
                    id: 'what',
                    header: t('erp.migration.col.what'),
                    cell: ({ row }) => {
                        const said = migrationRowSummary(kind, row.original.content, pack.sourceCurrency);
                        if (!said) return <span className="text-content-muted">{t('erp.migration.rows.hidden')}</span>;
                        return (
                            <span className="block min-w-0 break-words">
                                <span className="text-content-emphasis">{said.name}</span>
                                {row.original.sourceId && <span className="block font-mono text-xs text-content-muted">{row.original.sourceId}</span>}
                            </span>
                        );
                    },
                },
                {
                    id: 'amount',
                    header: t('erp.migration.col.amount'),
                    cell: ({ row }) => {
                        const said = migrationRowSummary(kind, row.original.content, pack.sourceCurrency);
                        if (!said?.amount) return <span className="text-content-muted">—</span>;
                        const amount = migrationMoney(said.amount, said.currency, locale);
                        return <span className="whitespace-nowrap tabular-nums">{said.side ? `${t(`erp.migration.rows.${said.side === 'DEBIT' ? 'debit' : 'credit'}`)} ${amount}` : amount}</span>;
                    },
                },
                {
                    id: 'state',
                    header: t('erp.migration.col.state'),
                    accessorFn: (r) => r.rowStatus,
                    cell: ({ row }) => {
                        const { rowStatus, outcomeCode, setAsideCode } = row.original;
                        const why = rowStatus === 'SET_ASIDE' && setAsideCode ? t(`erp.migration.setAsideCode.${setAsideCode}`) : outcomeCode ? t(`erp.migration.outcome.${migrationOutcomeKey(outcomeCode)}`) : null;
                        return (
                            <span className="block space-y-tight">
                                <StatusBadge variant={MIGRATION_ROW_VARIANT[rowStatus]}>{t(`erp.migration.rowStatus.${rowStatus}`)}</StatusBadge>
                                {why && <span className="block text-xs text-content-muted">{why}</span>}
                            </span>
                        );
                    },
                },
                ...(mayLeave
                    ? [
                          {
                              id: 'actions',
                              header: '',
                              cell: ({ row }: { row: { original: MigrationRowWire } }) =>
                                  row.original.mayBeSetAside ? (
                                      <Button variant="secondary" size="sm" onClick={() => setSetting(row.original)} id={`erp-migration-set-aside-${row.original.lineNo}`}>
                                          {t('erp.migration.action.setAside')}
                                      </Button>
                                  ) : null,
                          },
                      ]
                    : []),
            ]),
        [t, locale, kind, pack.sourceCurrency, mayLeave],
    );
    return (
        <>
            {read.data && !read.data.contentShown && <InlineNotice variant="info" id="erp-migration-rows-withheld">{t('erp.migration.rows.withheld')}</InlineNotice>}
            {read.error && <InlineNotice variant="error" id="erp-migration-rows-error">{t('erp.migration.rows.failed')}</InlineNotice>}
            <DataTable<MigrationRowWire>
                data={rows}
                columns={columns}
                loading={read.isLoading && !read.data}
                getRowId={(r) => r.id}
                selectionEnabled={false}
                data-testid="erp-migration-rows-table"
                resourceName={(plural) => t(plural ? 'erp.migration.resource.rows' : 'erp.migration.resource.row')}
                emptyState={<EmptyState icon={BulletList} title={t('erp.migration.empty.noRows')} description={t('erp.migration.empty.noRowsDesc')} />}
            />
            {next !== null && (
                <div className="flex flex-col items-center gap-tight">
                    <Button variant="secondary" size="sm" onClick={() => void loadMore()} loading={more === 'loading'} disabled={more === 'loading'} id="erp-migration-rows-more">
                        {t('erp.migration.rows.more')}
                    </Button>
                    {more === 'failed' && <p className="text-xs text-content-error" role="alert">{t('erp.migration.rows.failed')}</p>}
                </div>
            )}
            {setting && <SetAsideModal pack={pack} kind={kind} row={setting} acts={acts} onClose={() => setSetting(null)} />}
        </>
    );
}
