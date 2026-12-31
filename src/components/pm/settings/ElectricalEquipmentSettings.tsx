'use client';

/**
 * The PM module's settings → Equipment library (Islestone module A34c;
 * Islestone's `src/components/settings/ElectricalEquipmentSettings.tsx`,
 * sub-phase 4.6b, same licensor; its owner decision 413; its
 * `docs/electrical.md`, "The equipment library"): the workspace's equipment,
 * each a kind, a manufacturer, a model and the kind's datasheet values, typed
 * once for the workspace's electrical designs. Add, change and delete (the undo
 * toast) an entry, and import one kind's entries from a CSV the person typed
 * (there is no shared catalogue: decision 413).
 *
 * The page reads `GET /pm/electrical-equipment` (no values) and an entry with
 * its values when it is opened; a change names the version read
 * (`If-Match`). The writes are offered only when `canManage` is true, asked on
 * the server (`mayManageEquipmentLibrary`). A drawing copies an entry's values,
 * so a change here changes no drawing. The form and the import are in
 * `ElectricalEquipmentDialogs.tsx`.
 */
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useCallback, useMemo, useState } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { EQUIPMENT_PATH, useEquipmentList, useEquipmentWrites } from '@/components/pm/canvas/electrical/use-equipment-library';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { createColumns } from '@/components/ui/table';
import type { EquipmentEntry, EquipmentSummary } from '@/lib/pm/electrical/equipment';

import { refusalText } from './settings-data';
import { useUndoDelete } from './use-undo-delete';
import { WhoMayChange } from './WhoMayChange';

/** The open form: a new entry (`null`), or one read with its values. */
type Editing = { entry: EquipmentEntry | null } | null;

// The spec and its validators come with a dialog, when one is opened.
const EquipmentFormDialog = dynamic(() => import('./ElectricalEquipmentDialogs').then((m) => m.EquipmentFormDialog), { ssr: false });
const EquipmentImportDialog = dynamic(() => import('./ElectricalEquipmentDialogs').then((m) => m.EquipmentImportDialog), { ssr: false });

const withoutEntry = (id: string) => (list: { entries: EquipmentSummary[]; limit: number } | undefined) => (list ? { ...list, entries: list.entries.filter((e) => e.id !== id) } : list);

export function ElectricalEquipmentSettings({ canManage, back }: { /** `pm_admin.manage`. */ canManage: boolean; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings.electricalEquipment');
    const tCommon = useTranslations('modules.pm.settings.common');
    const tKinds = useTranslations('modules.pm.electrical.symbols');
    const toast = useToast();
    const list = useEquipmentList([]);
    const writes = useEquipmentWrites();
    const undoDelete = useUndoDelete();
    const [editing, setEditing] = useState<Editing>(null);
    const [importing, setImporting] = useState(false);
    const [loadingEntry, setLoadingEntry] = useState(false);

    const { fetchEntry } = writes;
    const openEdit = useCallback(async (entry: EquipmentSummary) => {
        setLoadingEntry(true);
        try {
            setEditing({ entry: await fetchEntry(entry.id) });
        } catch (err) {
            toast.error(refusalText(err, t('loadFailed')));
        } finally {
            setLoadingEntry(false);
        }
    }, [fetchEntry, toast, t]);

    const columns = useMemo(
        () =>
            createColumns<EquipmentSummary>([
                { id: 'kind', header: t('col.kind'), cell: ({ row }) => tKinds(row.original.kind) },
                { id: 'manufacturer', header: t('col.manufacturer'), cell: ({ row }) => <span className="text-content-emphasis">{row.original.manufacturer}</span> },
                { id: 'model', header: t('col.model'), cell: ({ row }) => row.original.model },
                ...(canManage
                    ? [
                          {
                              id: 'actions',
                              header: tCommon('actions'),
                              cell: ({ row }: { row: { original: EquipmentSummary } }) => {
                                  const entry = row.original;
                                  const name = `${entry.manufacturer} ${entry.model}`;
                                  return (
                                      <div className="flex flex-wrap gap-tight">
                                          <Button variant="ghost" size="sm" text={t('edit')} aria-label={t('editNamed', { name })} disabled={loadingEntry} onClick={() => void openEdit(entry)} />
                                          <Button
                                              variant="ghost"
                                              size="sm"
                                              text={tCommon('delete')}
                                              aria-label={tCommon('deleteNamed', { name })}
                                              onClick={() =>
                                                  undoDelete({
                                                      path: EQUIPMENT_PATH,
                                                      without: withoutEntry(entry.id),
                                                      deletePath: `${EQUIPMENT_PATH}/${encodeURIComponent(entry.id)}`,
                                                      message: t('deleted', { name }),
                                                  })
                                              }
                                          />
                                      </div>
                                  );
                              },
                          },
                      ]
                    : []),
            ]),
        [t, tCommon, tKinds, canManage, undoDelete, loadingEntry, openEdit],
    );

    const entries = list.data?.entries ?? [];
    return (
        <EntityListPage<EquipmentSummary>
            header={{
                title: t('title'),
                description: t('description'),
                back,
                count: list.data ? entries.length : undefined,
                actions: canManage ? (
                    <div className="flex flex-wrap gap-tight">
                        <Button id="pm-import-equipment-btn" variant="secondary" text={t('import')} onClick={() => setImporting(true)} />
                        <Button id="pm-new-equipment-btn" variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('create')} onClick={() => setEditing({ entry: null })} />
                    </div>
                ) : undefined,
            }}
            table={{
                data: entries,
                columns,
                loading: list.isLoading,
                error: list.error ? t('loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: canManage ? t('empty') : t('emptyReadOnly'),
                resourceName: (plural: boolean) => (plural ? t('resourcePlural') : t('resource')),
                'data-testid': 'pm-settings-equipment-table',
            }}
        >
            {!canManage && <WhoMayChange>{t('readOnly')}</WhoMayChange>}
            {editing && <EquipmentFormDialog entry={editing.entry} onClose={() => setEditing(null)} />}
            {importing && <EquipmentImportDialog onClose={() => setImporting(false)} />}
        </EntityListPage>
    );
}
