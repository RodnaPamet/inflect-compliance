'use client';

/**
 * The PM module's settings → Projects: every project, archived ones
 * included; create (a team, a name and a key prefix), rename, archive behind
 * a typed confirmation (its work items stop taking changes), and unarchive.
 * Delete, restore and a key-prefix change stay the API's. The create dialog
 * is `ProjectCreateDialog`, shared with the Projects page.
 *
 * Islestone module A4b: Islestone's `ProjectsSettings.tsx`, same licensor,
 * cut to A2's project (no initiative or rates yet). A5c adds each
 * project's custom fields (`CustomFieldsManager`, offered on
 * `manageCustomFields`); A7c3b "Save as template" (offered on
 * `manageProjectTemplates`, asked on the server), its open items when asked;
 * A14c the due date: its column, and "Change due date" on `editProject`.
 */
import { Plus } from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { createColumns } from '@/components/ui/table';
import { formatDate } from '@inflect/ui/lib/format-date';
import { TEMPLATE_LIMITS } from '@/lib/pm/work-items/templates';
import type { TemplateAffordances } from '@/lib/pm/work-items/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { ProjectCreateDialog } from './ProjectCreateDialog';
import { PM_SETTINGS_PAGES, refusalText, SETTINGS_PATHS, type PmSettingsAffordances, type SettingsProject, useProjects, useSettingsApi, useTeams } from './settings-data';
import { SettingsFormModal } from './SettingsFormModal';
import { TypedConfirmModal } from './TypedConfirmModal';

// Loaded when a person who may define fields opens them (A5c).
const CustomFieldsManager = dynamic(() => import('@/components/pm/work-items/fields/CustomFieldsManager').then((m) => m.CustomFieldsManager), { ssr: false });

export function ProjectsSettings({ affordances, templates, back }: { affordances: PmSettingsAffordances; templates: TemplateAffordances; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings');
    const toast = useToast();
    const tenantHref = useTenantHref();
    const { data, error, isLoading } = useProjects();
    const { data: teams } = useTeams();
    const { send, revalidate } = useSettingsApi();
    const [creating, setCreating] = useState(false);
    const [renaming, setRenaming] = useState<SettingsProject | null>(null);
    const [archiving, setArchiving] = useState<SettingsProject | null>(null);
    const [fieldsOf, setFieldsOf] = useState<SettingsProject | null>(null);
    const [savingAsTemplate, setSavingAsTemplate] = useState<SettingsProject | null>(null);
    const [templateName, setTemplateName] = useState('');
    const [includeItems, setIncludeItems] = useState(false);
    const [name, setName] = useState('');
    const [dueDateOf, setDueDateOf] = useState<SettingsProject | null>(null);
    const [dueDate, setDueDate] = useState<string | null>(null);
    const teamName = useMemo(() => new Map((teams ?? []).map((x) => [x.id, x.name])), [teams]);

    const columns = useMemo(() => {
        const unarchive = async (project: SettingsProject) => {
            try {
                await send('POST', `${SETTINGS_PATHS.project(project.id)}/archive`, { archived: false });
                await revalidate(SETTINGS_PATHS.projects);
                toast.success(t('projects.unarchivedToast', { name: project.name }));
            } catch (err) {
                toast.error(refusalText(err, t('common.failed')));
            }
        };
        const showActions = affordances.editProject || affordances.archiveProject || affordances.manageCustomFields || templates.manageProjectTemplates;
        return createColumns<SettingsProject>([
            {
                id: 'name',
                header: t('projects.col.name'),
                cell: ({ row }) => (
                    <Link href={tenantHref(`/pm/projects/${row.original.keyPrefix}`)} className="text-content-emphasis hover:underline">
                        {row.original.name}
                    </Link>
                ),
            },
            { id: 'key', header: t('projects.col.key'), cell: ({ row }) => <span className="font-mono text-xs">{row.original.keyPrefix}</span> },
            { id: 'team', header: t('projects.col.team'), cell: ({ row }) => teamName.get(row.original.teamId) ?? '' },
            { id: 'dueDate', header: t('projects.col.dueDate'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.dueDate, '')}</span> },
            { id: 'status', header: t('projects.col.status'), cell: ({ row }) => (row.original.archivedAt ? t('common.archived') : t('common.active')) },
            ...(showActions
                ? [
                      {
                          id: 'actions',
                          header: t('common.actions'),
                          cell: ({ row }: { row: { original: SettingsProject } }) => {
                              const project = row.original;
                              return (
                                  <div className="flex flex-wrap gap-tight">
                                      {affordances.editProject && (
                                          <Button
                                              variant="ghost"
                                              size="sm"
                                              text={t('common.rename')}
                                              aria-label={t('common.renameNamed', { name: project.name })}
                                              onClick={() => {
                                                  setName(project.name);
                                                  setRenaming(project);
                                              }}
                                          />
                                      )}
                                      {affordances.editProject && !project.archivedAt && (
                                          <Button
                                              variant="ghost"
                                              size="sm"
                                              text={t('projects.editDueDate')}
                                              aria-label={t('projects.editDueDateNamed', { name: project.name })}
                                              onClick={() => {
                                                  setDueDate(project.dueDate ?? null);
                                                  setDueDateOf(project);
                                              }}
                                          />
                                      )}
                                      {affordances.manageCustomFields && !project.archivedAt && (
                                          <Button
                                              variant="ghost"
                                              size="sm"
                                              text={t('projects.fields')}
                                              aria-label={t('projects.fieldsNamed', { name: project.name })}
                                              onClick={() => setFieldsOf(project)}
                                          />
                                      )}
                                      {templates.manageProjectTemplates && (
                                          <Button
                                              variant="ghost"
                                              size="sm"
                                              text={t('projects.saveAsTemplate')}
                                              aria-label={t('projects.saveAsTemplateNamed', { name: project.name })}
                                              onClick={() => {
                                                  setTemplateName(project.name);
                                                  setIncludeItems(false);
                                                  setSavingAsTemplate(project);
                                              }}
                                          />
                                      )}
                                      {affordances.archiveProject &&
                                          (project.archivedAt ? (
                                              <Button
                                                  variant="ghost"
                                                  size="sm"
                                                  text={t('common.unarchive')}
                                                  aria-label={t('common.unarchiveNamed', { name: project.name })}
                                                  onClick={() => void unarchive(project)}
                                              />
                                          ) : (
                                              <Button
                                                  variant="ghost"
                                                  size="sm"
                                                  text={t('common.archive')}
                                                  aria-label={t('common.archiveNamed', { name: project.name })}
                                                  onClick={() => setArchiving(project)}
                                              />
                                          ))}
                                  </div>
                              );
                          },
                      },
                  ]
                : []),
        ]);
    }, [t, tenantHref, teamName, affordances, templates, send, revalidate, toast]);

    const saveAsTemplate = async (): Promise<string | null> => {
        const project = savingAsTemplate;
        if (!project) return null;
        const value = templateName.trim();
        if (!value) return t('common.nameRequired');
        try {
            await send('POST', SETTINGS_PATHS.projectTemplates, { fromProjectId: project.id, name: value, includeItems });
            await revalidate(SETTINGS_PATHS.projectTemplates, SETTINGS_PATHS.projectTemplatesAll);
            toast.success(t('projects.savedAsTemplate', { name: value }));
            return null;
        } catch (err) {
            return refusalText(err, t('common.failed'));
        }
    };

    const rename = async (): Promise<string | null> => {
        const project = renaming;
        if (!project) return null;
        const value = name.trim();
        if (!value) return t('common.nameRequired');
        try {
            await send('PATCH', SETTINGS_PATHS.project(project.id), { name: value });
            await revalidate(SETTINGS_PATHS.projects);
            return null;
        } catch (err) {
            return refusalText(err, t('common.failed'));
        }
    };
    const saveDueDate = async (): Promise<string | null> => {
        const project = dueDateOf;
        if (!project) return null;
        try {
            await send('PATCH', SETTINGS_PATHS.project(project.id), { dueDate });
            await revalidate(SETTINGS_PATHS.projects);
            toast.success(t('projects.dueDateSaved', { name: project.name }));
            return null;
        } catch (err) {
            return refusalText(err, t('common.failed'));
        }
    };
    const archive = async (): Promise<string | null> => {
        const project = archiving;
        if (!project) return null;
        try {
            await send('POST', `${SETTINGS_PATHS.project(project.id)}/archive`, { archived: true });
            await revalidate(SETTINGS_PATHS.projects);
            toast.success(t('projects.archivedToast', { name: project.name }));
            return null;
        } catch (err) {
            return refusalText(err, t('common.failed'));
        }
    };

    return (
        <EntityListPage<SettingsProject>
            header={{
                title: t('projects.title'),
                description: t('projects.description'),
                back,
                actions: affordances.createProject ? (
                    <Button id="pm-new-project-btn" variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('projects.create')} onClick={() => setCreating(true)} />
                ) : undefined,
            }}
            table={{
                data: data ?? [],
                columns,
                loading: isLoading,
                error: error ? t('common.loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: t('projects.empty'),
                resourceName: (plural: boolean) => (plural ? t('projects.resourcePlural') : t('projects.resource')),
                'data-testid': 'pm-settings-projects-table',
            }}
        >
            <ProjectCreateDialog
                open={creating}
                onOpenChange={setCreating}
                teamsHref={tenantHref(PM_SETTINGS_PAGES.teams)}
                onCreated={async () => {
                    await revalidate(SETTINGS_PATHS.projects);
                }}
            />
            <SettingsFormModal
                open={savingAsTemplate !== null}
                onOpenChange={(v) => !v && setSavingAsTemplate(null)}
                title={t('projects.saveAsTemplateTitle', { name: savingAsTemplate?.name ?? '' })}
                description={t('projects.saveAsTemplateBody')}
                submitLabel={t('projects.saveAsTemplateSubmit')}
                onSubmit={saveAsTemplate}
            >
                <FormField label={t('projectTemplates.name')} required>
                    <Input id="pm-template-name-input" value={templateName} onChange={(e) => setTemplateName(e.target.value)} maxLength={TEMPLATE_LIMITS.nameLength} />
                </FormField>
                <FormField label={t('projects.includeItems')} description={t('projects.includeItemsHint')}>
                    <Switch id="pm-template-include-items" checked={includeItems} onCheckedChange={setIncludeItems} aria-label={t('projects.includeItems')} />
                </FormField>
            </SettingsFormModal>
            <SettingsFormModal
                open={renaming !== null}
                onOpenChange={(v) => !v && setRenaming(null)}
                title={t('projects.renameTitle')}
                submitLabel={t('common.save')}
                onSubmit={rename}
            >
                <FormField label={t('common.name')} required>
                    <Input id="pm-project-rename-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
                </FormField>
            </SettingsFormModal>
            <SettingsFormModal
                open={dueDateOf !== null}
                onOpenChange={(v) => !v && setDueDateOf(null)}
                title={t('projects.editDueDateTitle', { name: dueDateOf?.name ?? '' })}
                submitLabel={t('common.save')}
                onSubmit={saveDueDate}
            >
                <FormField label={t('projects.dueDate')} description={t('projects.dueDateHint')}>
                    <DatePicker id="pm-project-due-date-edit" value={parseYMD(dueDate)} onChange={(d) => setDueDate(toYMD(d))} clearable />
                </FormField>
            </SettingsFormModal>
            <TypedConfirmModal
                open={archiving !== null}
                onOpenChange={(v) => !v && setArchiving(null)}
                title={t('projects.archiveTitle', { name: archiving?.name ?? '' })}
                body={t('projects.archiveBody')}
                word={archiving?.keyPrefix ?? ''}
                fieldLabel={t('projects.archiveTypeToConfirm', { prefix: archiving?.keyPrefix ?? '' })}
                confirmLabel={t('projects.archiveConfirm')}
                onConfirm={archive}
            />
            {fieldsOf && (
                <CustomFieldsManager projectId={fieldsOf.id} projectName={fieldsOf.name} open onOpenChange={(open) => !open && setFieldsOf(null)} />
            )}
        </EntityListPage>
    );
}
