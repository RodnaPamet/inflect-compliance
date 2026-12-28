'use client';

/**
 * The PM module's settings → Project templates (Islestone module A7c3b;
 * Islestone's `ProjectTemplatesSettings.tsx`, same licensor): the workspace's project templates with what each holds;
 * rename, archive, restore and delete (through the undo toast) for a viewer
 * offered `manageProjectTemplates`, asked on the server. A template is made
 * from a project ("Save as template" in settings → Projects); its content is
 * not edited here. The list is read by whoever may create a project; anybody else is
 * told so, and nothing is asked for them.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { createColumns } from '@/components/ui/table';
import { TEMPLATE_LIMITS, type ProjectTemplateSummary } from '@/lib/pm/work-items/templates';
import type { TemplateAffordances } from '@/lib/pm/work-items/types';

import { refusalText, SETTINGS_PATHS, useAllProjectTemplates, useSettingsApi } from './settings-data';
import { SettingsFormModal } from './SettingsFormModal';
import { useUndoDelete, withoutRow } from './use-undo-delete';
import { WhoMayChange } from './WhoMayChange';

export function ProjectTemplatesSettings({ templates, back }: { templates: TemplateAffordances; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings');
    const toast = useToast();
    const { data, error, isLoading } = useAllProjectTemplates(templates.useProjectTemplates);
    const { send, revalidate } = useSettingsApi();
    const undoDelete = useUndoDelete();
    const [renaming, setRenaming] = useState<ProjectTemplateSummary | null>(null);
    const [name, setName] = useState('');
    const canManage = templates.manageProjectTemplates;

    const columns = useMemo(() => {
        const setArchived = async (template: ProjectTemplateSummary, archived: boolean) => {
            try {
                await send('PATCH', SETTINGS_PATHS.projectTemplate(template.id), { archived });
                await revalidate(SETTINGS_PATHS.projectTemplatesAll, SETTINGS_PATHS.projectTemplates);
            } catch (err) {
                toast.error(refusalText(err, t('common.failed')));
            }
        };
        return createColumns<ProjectTemplateSummary>([
            { id: 'name', header: t('projectTemplates.col.name'), cell: ({ row }) => <span className="text-content-emphasis">{row.original.name}</span> },
            {
                id: 'holds',
                header: t('projectTemplates.col.holds'),
                cell: ({ row }) =>
                    row.original.counts
                        ? t('projectTemplates.holds', {
                              fields: row.original.counts.customFields,
                              milestones: row.original.counts.milestones,
                              templates: row.original.counts.itemTemplates,
                              items: row.original.counts.items,
                              checklists: row.original.counts.checklists,
                          })
                        : t('projectTemplates.unreadable'),
            },
            { id: 'status', header: t('projectTemplates.col.status'), cell: ({ row }) => (row.original.archived ? t('common.archived') : t('common.active')) },
            ...(canManage
                ? [
                      {
                          id: 'actions',
                          header: t('common.actions'),
                          cell: ({ row }: { row: { original: ProjectTemplateSummary } }) => {
                              const template = row.original;
                              return (
                                  <div className="flex flex-wrap gap-tight">
                                      <Button
                                          variant="ghost"
                                          size="sm"
                                          text={t('common.rename')}
                                          aria-label={t('common.renameNamed', { name: template.name })}
                                          onClick={() => {
                                              setName(template.name);
                                              setRenaming(template);
                                          }}
                                      />
                                      <Button
                                          variant="ghost"
                                          size="sm"
                                          text={template.archived ? t('common.unarchive') : t('common.archive')}
                                          aria-label={template.archived ? t('common.unarchiveNamed', { name: template.name }) : t('common.archiveNamed', { name: template.name })}
                                          onClick={() => void setArchived(template, !template.archived)}
                                      />
                                      <Button
                                          variant="ghost"
                                          size="sm"
                                          text={t('common.delete')}
                                          aria-label={t('common.deleteNamed', { name: template.name })}
                                          onClick={() =>
                                              undoDelete<ProjectTemplateSummary[]>({
                                                  path: SETTINGS_PATHS.projectTemplatesAll,
                                                  without: withoutRow(template.id),
                                                  deletePath: SETTINGS_PATHS.projectTemplate(template.id),
                                                  message: t('projectTemplates.deleted', { name: template.name }),
                                                  alsoRevalidate: [SETTINGS_PATHS.projectTemplates],
                                              })
                                          }
                                      />
                                  </div>
                              );
                          },
                      },
                  ]
                : []),
        ]);
    }, [t, canManage, send, revalidate, toast, undoDelete]);

    const rename = async (): Promise<string | null> => {
        if (!renaming) return null;
        const value = name.trim();
        if (!value) return t('common.nameRequired');
        try {
            await send('PATCH', SETTINGS_PATHS.projectTemplate(renaming.id), { name: value });
            await revalidate(SETTINGS_PATHS.projectTemplatesAll, SETTINGS_PATHS.projectTemplates);
            return null;
        } catch (err) {
            return refusalText(err, t('common.failed'));
        }
    };

    const header = { title: t('projectTemplates.title'), description: t('projectTemplates.description'), back };
    if (!templates.useProjectTemplates)
        return (
            <DashboardLayout header={header} data-testid="pm-settings-project-templates-closed">
                <WhoMayChange unseen>{t('projectTemplates.creatorsOnly')}</WhoMayChange>
            </DashboardLayout>
        );

    return (
        <EntityListPage<ProjectTemplateSummary>
            header={header}
            table={{
                data: data ?? [],
                columns,
                loading: isLoading,
                error: error ? t('common.loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: t('projectTemplates.empty'),
                resourceName: (plural: boolean) => (plural ? t('projectTemplates.resourcePlural') : t('projectTemplates.resource')),
                'data-testid': 'pm-settings-project-templates-table',
            }}
        >
            <SettingsFormModal
                open={renaming !== null}
                onOpenChange={(v) => !v && setRenaming(null)}
                title={t('projectTemplates.renameTitle')}
                submitLabel={t('common.save')}
                onSubmit={rename}
            >
                <FormField label={t('projectTemplates.name')} required>
                    <Input id="pm-project-template-name-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={TEMPLATE_LIMITS.nameLength} />
                </FormField>
            </SettingsFormModal>
        </EntityListPage>
    );
}
