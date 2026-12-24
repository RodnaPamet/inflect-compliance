'use client';

/**
 * The asset classes of the book (Inflect Business P18): the accounts, the
 * life and the tax category a new asset starts from. A class is changed for
 * the assets drafted after it, and retired rather than deleted; retiring is
 * final.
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
import { assetClassesPath, type AssetClassRow } from '@/lib/erp/assets/register-ui';
import { AssetFormModal } from './AssetFormModal';
import type { AssetViewProps } from './AssetsClient';
import { ClassModal } from './ClassModal';
import { useAssetSend } from './use-asset-send';

function RetireModal({ bookId, row, onClose, onStale, onDone }: { bookId: string; row: AssetClassRow; onClose: () => void; onStale: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const { saving, error, send } = useAssetSend(onStale);
    const submit = async () => {
        const sent = await send(`${assetClassesPath(bookId)}/${row.id}`, { expectedVersion: row.version, retire: true }, 'PATCH');
        if (sent.ok) onDone();
    };
    return (
        <AssetFormModal
            id="erp-asset-class-retire"
            title={t('erp.assetRegister.classes.retireTitle', { code: row.code })}
            description={t('erp.assetRegister.classes.retireDescription')}
            confirmLabel={t('erp.assetRegister.classes.retireConfirm')}
            destructive
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        />
    );
}

export function ClassesView({ bookId, filterDefs, strip, notice, classes, viewer, refresh }: AssetViewProps) {
    const t = useTranslations('modules');
    const toast = useToast();
    const { search } = useFilters();
    const [editing, setEditing] = useState<AssetClassRow | 'new' | null>(null);
    const [retiring, setRetiring] = useState<AssetClassRow | null>(null);
    const term = search.trim().toLowerCase();
    const rows = useMemo(() => (classes ?? []).filter((c) => !term || `${c.code} ${c.label}`.toLowerCase().includes(term)), [classes, term]);
    const close = () => {
        setEditing(null);
        setRetiring(null);
    };
    const done = (message: string) => {
        close();
        toast.success(message);
        refresh();
    };
    const stale = () => {
        close();
        toast.error(t('erp.assetRegister.refusal.ERP_STALE_VERSION'));
        refresh();
    };

    const columns = useMemo(
        () =>
            createColumns<AssetClassRow>([
                {
                    id: 'class',
                    header: t('erp.assetRegister.register.colClass'),
                    accessorFn: (r) => r.code,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="text-content-emphasis">{row.original.label}</span>
                            <span className="font-mono text-xs text-content-muted">{row.original.code}</span>
                        </span>
                    ),
                },
                {
                    id: 'life',
                    header: t('erp.assetRegister.classes.life'),
                    accessorFn: (r) => r.usefulLifeMonths,
                    cell: ({ row }) => <span className="tabular-nums">{row.original.usefulLifeMonths}</span>,
                },
                {
                    id: 'taxCategory',
                    header: t('erp.assetRegister.classes.taxCategory'),
                    accessorFn: (r) => r.taxCategory,
                    cell: ({ row }) => t(`erp.assetRegister.taxCategory.${row.original.taxCategory}`),
                },
                {
                    id: 'accounts',
                    header: t('erp.assetRegister.classes.accounts'),
                    cell: ({ row }) => (
                        <span className="block max-w-40 whitespace-normal text-xs tabular-nums text-content-muted">
                            {t('erp.assetRegister.classes.accountsLine', {
                                cost: row.original.costAccount, accumulated: row.original.accumulatedAccount, expense: row.original.expenseAccount,
                            })}
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('erp.assetRegister.colStatus'),
                    accessorFn: (r) => r.classStatus,
                    cell: ({ row }) => {
                        const active = row.original.classStatus === 'ACTIVE';
                        return <StatusBadge variant={active ? 'success' : 'neutral'}>{t(active ? 'erp.assetRegister.classes.active' : 'erp.assetRegister.classes.retired')}</StatusBadge>;
                    },
                },
                ...(viewer.manages
                    ? [
                          {
                              id: 'actions',
                              header: t('erp.assetRegister.colActions'),
                              cell: ({ row }: { row: { original: AssetClassRow } }) =>
                                  row.original.classStatus === 'ACTIVE' ? (
                                      <span className="flex flex-wrap gap-tight">
                                          <Button variant="ghost" size="sm" onClick={() => setEditing(row.original)} id={`erp-asset-class-edit-${row.original.id}`}>
                                              {t('erp.assetRegister.classes.edit')}
                                          </Button>
                                          <Button variant="ghost" size="sm" onClick={() => setRetiring(row.original)} id={`erp-asset-class-retire-${row.original.id}`}>
                                              {t('erp.assetRegister.classes.retire')}
                                          </Button>
                                      </span>
                                  ) : null,
                          },
                      ]
                    : []),
            ]),
        [t, viewer.manages],
    );

    const empty = !bookId
        ? { title: t('erp.assetRegister.noBooks'), description: t('erp.assetRegister.noBooksDesc') }
        : term
          ? { title: t('erp.assetRegister.classes.emptyMatchingTitle'), description: t('erp.assetRegister.emptyMatchingDesc') }
          : { title: t('erp.assetRegister.classes.noClasses'), description: t('erp.assetRegister.classes.noClassesDesc') };

    return (
        <EntityListPage<AssetClassRow>
            header={{
                title: t('erp.assetRegister.title'),
                description: t('erp.assetRegister.classes.description'),
                actions:
                    bookId && viewer.manages ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')} id="erp-asset-class-new">
                            {t('erp.assetRegister.classes.newClass')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs, searchId: 'erp-asset-classes-search', searchPlaceholder: t('erp.assetRegister.classes.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: bookId !== null && classes === null && !notice,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                'data-testid': 'erp-asset-classes-table',
                resourceName: (plural) => (plural ? t('erp.assetRegister.classes.resourcePlural') : t('erp.assetRegister.classes.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
        >
            {editing && bookId && (
                <ClassModal
                    bookId={bookId}
                    current={editing === 'new' ? null : editing}
                    onClose={close}
                    onStale={stale}
                    onDone={() => done(t(editing === 'new' ? 'erp.assetRegister.classes.added' : 'erp.assetRegister.classes.changed'))}
                />
            )}
            {retiring && bookId && <RetireModal bookId={bookId} row={retiring} onClose={close} onStale={stale} onDone={() => done(t('erp.assetRegister.classes.retiredDone'))} />}
        </EntityListPage>
    );
}
