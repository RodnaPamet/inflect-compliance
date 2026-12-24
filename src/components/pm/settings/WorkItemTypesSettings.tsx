'use client';

/**
 * The PM module's settings → Work item types: create, rename, archive and
 * unarchive. An archived type stays on the items that have it and is refused
 * for new ones. Names only: icon, colour and order are the API's. A type's
 * name opens its fields (A10b). "Add the Question type" (A10c, Islestone's
 * owner decision 116) makes a type with the preset's field set in one request;
 * its name is offered as "Question" and can be changed when that is taken. A
 * type links to its review steps and says when they hold Done (A13d4).
 *
 * Islestone module A4a: Islestone's `WorkItemTypesSettings.tsx`, same
 * licensor.
 */
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { createColumns } from '@/components/ui/table';

import { useTenantHref } from '@/lib/tenant-context-provider';

import { PM_SETTINGS_PAGES, refusalText, SETTINGS_PATHS, type PmSettingsAffordances, type SettingsType, useSettingsApi, useWorkItemTypes } from './settings-data';
import { SettingsFormModal } from './SettingsFormModal';

type Editing = { mode: 'create' } | { mode: 'question' } | { mode: 'rename'; type: SettingsType } | null;

export function WorkItemTypesSettings({ affordances, back }: { affordances: PmSettingsAffordances; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings');
    const toast = useToast();
    const tenantHref = useTenantHref();
    const { data, error, isLoading } = useWorkItemTypes();
    const { send, revalidate } = useSettingsApi();
    const [editing, setEditing] = useState<Editing>(null);
    const [name, setName] = useState('');
    const canManage = affordances.manageWorkConfig;

    const columns = useMemo(() => {
        const setArchived = async (type: SettingsType, archived: boolean) => {
            try {
                await send('PATCH', SETTINGS_PATHS.type(type.id), { archived });
                await revalidate(SETTINGS_PATHS.types);
            } catch (err) {
                toast.error(refusalText(err, t('common.failed')));
            }
        };
        return createColumns<SettingsType>([
            { id: 'name', header: t('types.col.name'), cell: ({ row }) => (
                    <Link href={tenantHref(PM_SETTINGS_PAGES.type(row.original.id))} className="text-content-emphasis hover:underline">
                        {row.original.name}
                    </Link>
                ) },
            { id: 'status', header: t('types.col.status'), cell: ({ row }) => (row.original.archivedAt ? t('common.archived') : t('common.active')) },
            {
                id: 'review',
                header: t('types.col.review'),
                cell: ({ row }) => (
                    <div className="flex flex-wrap items-baseline gap-tight">
                        <Link
                            href={tenantHref(PM_SETTINGS_PAGES.typeReviewSteps(row.original.id))}
                            aria-label={t('types.reviewStepsFor', { name: row.original.name })}
                            className="text-content-emphasis hover:underline"
                        >
                            {t('types.reviewSteps')}
                        </Link>
                        {row.original.reviewRequiredForDone && <span className="text-xs text-content-muted">{t('types.reviewRequired')}</span>}
                    </div>
                ),
            },
            ...(canManage
                ? [
                      {
                          id: 'actions',
                          header: t('common.actions'),
                          cell: ({ row }: { row: { original: SettingsType } }) => {
                              const type = row.original;
                              return (
                                  <div className="flex flex-wrap gap-tight">
                                      <Button
                                          variant="ghost"
                                          size="sm"
                                          text={t('common.rename')}
                                          aria-label={t('common.renameNamed', { name: type.name })}
                                          onClick={() => {
                                              setName(type.name);
                                              setEditing({ mode: 'rename', type });
                                          }}
                                      />
                                      <Button
                                          variant="ghost"
                                          size="sm"
                                          text={type.archivedAt ? t('common.unarchive') : t('common.archive')}
                                          aria-label={type.archivedAt ? t('common.unarchiveNamed', { name: type.name }) : t('common.archiveNamed', { name: type.name })}
                                          onClick={() => void setArchived(type, !type.archivedAt)}
                                      />
                                  </div>
                              );
                          },
                      },
                  ]
                : []),
        ]);
    }, [t, canManage, send, revalidate, toast, tenantHref]);

    const submit = async (): Promise<string | null> => {
        if (!editing) return null;
        const value = name.trim();
        if (!value) return t('common.nameRequired');
        try {
            if (editing.mode !== 'rename') {
                await send('POST', editing.mode === 'question' ? SETTINGS_PATHS.questionType : '/pm/work-item-types', { name: value });
                toast.success(t('types.created', { name: value }));
            } else {
                await send('PATCH', SETTINGS_PATHS.type(editing.type.id), { name: value });
            }
            await revalidate(SETTINGS_PATHS.types);
            return null;
        } catch (err) {
            return refusalText(err, t('common.failed'));
        }
    };

    return (
        <EntityListPage<SettingsType>
            header={{
                title: t('types.title'),
                description: t('types.description'),
                back,
                actions: canManage ? (
                    <div className="flex flex-wrap gap-tight">
                        <Button
                            id="pm-add-question-type-btn"
                            variant="secondary"
                            text={t('types.question.add')}
                            onClick={() => {
                                setName(t('types.question.name'));
                                setEditing({ mode: 'question' });
                            }}
                        />
                        <Button
                            id="pm-new-type-btn"
                            variant="primary"
                            icon={<Plus className="size-4" aria-hidden />}
                            text={t('types.create')}
                            onClick={() => {
                                setName('');
                                setEditing({ mode: 'create' });
                            }}
                        />
                    </div>
                ) : undefined,
            }}
            table={{
                data: data ?? [],
                columns,
                loading: isLoading,
                error: error ? t('common.loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: t('types.empty'),
                resourceName: (plural: boolean) => (plural ? t('types.resourcePlural') : t('types.resource')),
                'data-testid': 'pm-settings-types-table',
            }}
        >
            <SettingsFormModal
                open={editing !== null}
                onOpenChange={(v) => !v && setEditing(null)}
                title={editing?.mode === 'rename' ? t('types.renameTitle') : editing?.mode === 'question' ? t('types.question.add') : t('types.createTitle')}
                submitLabel={editing?.mode === 'rename' ? t('common.save') : editing?.mode === 'question' ? t('types.question.submit') : t('types.createSubmit')}
                onSubmit={submit}
            >
                {editing?.mode === 'question' && <p className="text-sm text-content-muted">{t('types.question.description')}</p>}
                <FormField label={t('common.name')} required>
                    <Input id="pm-type-name-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
                </FormField>
            </SettingsFormModal>
        </EntityListPage>
    );
}
