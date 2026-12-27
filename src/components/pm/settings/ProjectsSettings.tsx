'use client';

/**
 * The PM module's settings → Projects: every project, archived ones
 * included; create (a team, a name and a key prefix), rename, archive behind
 * a typed confirmation (its work items stop taking changes), unarchive, and
 * delete behind the same confirmation (f5): everything in the project goes with it,
 * which no undo toast is long enough for, so "Deleted" lists what can be restored
 * (`DeletedProjectsView`). A key-prefix change stays the API's. The create dialog
 * is `ProjectCreateDialog`, shared with the Projects page.
 *
 * Islestone module A4b: Islestone's `ProjectsSettings.tsx`, same licensor,
 * cut to A2's project. A5c adds each
 * project's custom fields (`CustomFieldsManager`, offered on
 * `manageCustomFields`); A7c3b "Save as template" (offered on
 * `manageProjectTemplates`, asked on the server), its open items when asked;
 * A14c the due date: its column, and "Change due date" on `editProject`;
 * A16d the initiative a project serves: its column for a reader of goals, and
 * "Change initiative" on `linkProject`; A20c "Time", the project's billable
 * default and rates, for a person who may see rates (`rates`, asked on the
 * server). 8.4d: a private project says so beside its name, "Who can see this" opens its
 * people's page, and a template made from one is asked about once more.
 */
import { Plus } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { GOAL_PATHS } from '@/components/pm/goals/use-goals';
import { PROJECT_ACCESS_PATHS } from '@/components/pm/projects/access/access-data';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { takeBackRemoval } from '@/components/ui/hooks/use-toast-with-undo';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { refusalReasonOf } from '@/lib/pm/data/api-client';
import type { GoalAffordances } from '@/lib/pm/goals/types';
import { DELETED_DAYS } from '@/lib/pm/work-items/deleted-projects';
import { TEMPLATE_LIMITS } from '@/lib/pm/work-items/templates';
import type { TemplateAffordances } from '@/lib/pm/work-items/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { DeletedProjectsView } from './DeletedProjectsView';
import { ProjectCreateDialog } from './ProjectCreateDialog';
import { MoreRowAction, RowAction, RowActions } from './RowActions';
import { PM_SETTINGS_PAGES, refusalText, SETTINGS_PATHS, type PmSettingsAffordances, type SettingsProject, useInitiatives, useProjects, useSettingsApi, useTeams } from './settings-data';
import { SettingsFormModal } from './SettingsFormModal';
import { TypedConfirmModal } from './TypedConfirmModal';

// Loaded when a person who may define fields opens them (A5c).
const CustomFieldsManager = dynamic(() => import('@/components/pm/work-items/fields/CustomFieldsManager').then((m) => m.CustomFieldsManager), { ssr: false });
const ProjectTimeDialog = dynamic(() => import('@/components/pm/time/ProjectTimeDialog').then((m) => m.ProjectTimeDialog), { ssr: false });

const NO_GOALS = { view: false, linkProject: false };

export function ProjectsSettings({
    affordances,
    templates,
    goals = NO_GOALS,
    rates = false,
    back,
}: {
    affordances: PmSettingsAffordances;
    templates: TemplateAffordances;
    /** A project's initiative (A16d): shown with `view`, changed with `linkProject`, asked on the server. */
    goals?: Pick<GoalAffordances, 'view' | 'linkProject'>;
    /** "Time" (A20c): the project's billable default and rates, asked on the server. */
    rates?: boolean;
    back?: PageHeaderBack;
}) {
    const t = useTranslations('modules.pm.settings');
    // The delete's button through the catalogue's root, as the destructive-vocabulary guard reads it.
    const tm = useTranslations('modules');
    const tAccess = useTranslations('modules.pm.projectAccess');
    const toast = useToast();
    const tenantHref = useTenantHref();
    const push = useGuardedPush();
    const { data, error, isLoading } = useProjects();
    const { data: teams } = useTeams();
    const { send, revalidate } = useSettingsApi();
    const [creating, setCreating] = useState(false);
    const [renaming, setRenaming] = useState<SettingsProject | null>(null);
    const [archiving, setArchiving] = useState<SettingsProject | null>(null);
    const [deleting, setDeleting] = useState<SettingsProject | null>(null);
    const [showDeleted, setShowDeleted] = useState(false);
    const [fieldsOf, setFieldsOf] = useState<SettingsProject | null>(null);
    const [timeOf, setTimeOf] = useState<SettingsProject | null>(null);
    const [savingAsTemplate, setSavingAsTemplate] = useState<SettingsProject | null>(null);
    const [templateName, setTemplateName] = useState('');
    const [includeItems, setIncludeItems] = useState(false);
    /** The template of a private project is everybody's: whoever saves it says so once more (8.4d). */
    const [confirmPrivate, setConfirmPrivate] = useState(false);
    const [name, setName] = useState('');
    const [dueDateOf, setDueDateOf] = useState<SettingsProject | null>(null);
    const [dueDate, setDueDate] = useState<string | null>(null);
    const [linking, setLinking] = useState<SettingsProject | null>(null);
    const [initiativeId, setInitiativeId] = useState('');
    const { data: initiativeList } = useInitiatives(goals.view);
    const initiativeName = useMemo(() => new Map((initiativeList?.initiatives ?? []).map((x) => [x.id, x.name])), [initiativeList]);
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
        const showActions = affordances.editProject || affordances.archiveProject || affordances.manageCustomFields || templates.manageProjectTemplates || goals.linkProject || rates;
        return createColumns<SettingsProject>([
            {
                id: 'name',
                header: t('projects.col.name'),
                cell: ({ row }) => (
                    <TableTitleCell href={tenantHref(`/pm/projects/${row.original.keyPrefix}`)}>
                        <ProjectName isPrivate={row.original.isPrivate}>{row.original.name}</ProjectName>
                    </TableTitleCell>
                ),
            },
            { id: 'key', header: t('projects.col.key'), cell: ({ row }) => <span className="font-mono text-xs">{row.original.keyPrefix}</span> },
            { id: 'team', header: t('projects.col.team'), cell: ({ row }) => teamName.get(row.original.teamId) ?? '' },
            { id: 'dueDate', header: t('projects.col.dueDate'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.dueDate, '')}</span> },
            ...(goals.view
                ? [
                      {
                          // The initiative the project serves; a deleted or archived one is not listed by name.
                          id: 'initiative',
                          header: t('projects.col.initiative'),
                          cell: ({ row }: { row: { original: SettingsProject } }) =>
                              row.original.initiativeId ? (initiativeName.get(row.original.initiativeId) ?? t('projects.initiativeUnavailable')) : '',
                      },
                  ]
                : []),
            { id: 'status', header: t('projects.col.status'), cell: ({ row }) => (row.original.archivedAt ? t('common.archived') : t('common.active')) },
            ...(showActions
                ? [
                      {
                          id: 'actions',
                          header: t('common.actions'),
                          cell: ({ row }: { row: { original: SettingsProject } }) => {
                              const project = row.original;
                              return (
                                  <RowActions>
                                      <MoreRowAction label={tAccess('whoCanSee')} named={tAccess('whoCanSeeNamed', { name: project.name })} onClick={() => push(tenantHref(PROJECT_ACCESS_PATHS.page(project.keyPrefix)))} />
                                      {affordances.editProject && (
                                          <RowAction
                                              label={t('common.rename')}
                                              named={t('common.renameNamed', { name: project.name })}
                                              onClick={() => {
                                                  setName(project.name);
                                                  setRenaming(project);
                                              }}
                                          />
                                      )}
                                      {affordances.editProject && !project.archivedAt && (
                                          <MoreRowAction
                                              label={t('projects.editDueDate')}
                                              named={t('projects.editDueDateNamed', { name: project.name })}
                                              onClick={() => {
                                                  setDueDate(project.dueDate ?? null);
                                                  setDueDateOf(project);
                                              }}
                                          />
                                      )}
                                      {goals.linkProject && (
                                          <MoreRowAction
                                              label={t('projects.changeInitiative')}
                                              named={t('projects.changeInitiativeNamed', { name: project.name })}
                                              onClick={() => {
                                                  setInitiativeId(project.initiativeId ?? '');
                                                  setLinking(project);
                                              }}
                                          />
                                      )}
                                      {affordances.manageCustomFields && !project.archivedAt && (
                                          <MoreRowAction label={t('projects.fields')} named={t('projects.fieldsNamed', { name: project.name })} onClick={() => setFieldsOf(project)} />
                                      )}
                                      {rates && <MoreRowAction label={t('projects.time')} named={t('projects.timeNamed', { name: project.name })} onClick={() => setTimeOf(project)} />}
                                      {templates.manageProjectTemplates && (
                                          <MoreRowAction
                                              label={t('projects.saveAsTemplate')}
                                              named={t('projects.saveAsTemplateNamed', { name: project.name })}
                                              onClick={() => {
                                                  setTemplateName(project.name);
                                                  setIncludeItems(false);
                                                  setConfirmPrivate(false);
                                                  setSavingAsTemplate(project);
                                              }}
                                          />
                                      )}
                                      {affordances.archiveProject &&
                                          (project.archivedAt ? (
                                              <RowAction label={t('common.unarchive')} named={t('common.unarchiveNamed', { name: project.name })} onClick={() => void unarchive(project)} />
                                          ) : (
                                              <RowAction label={t('common.archive')} named={t('common.archiveNamed', { name: project.name })} onClick={() => setArchiving(project)} />
                                          ))}
                                      {affordances.archiveProject && (
                                          <RowAction label={t('common.delete')} named={t('common.deleteNamed', { name: project.name })} onClick={() => setDeleting(project)} />
                                      )}
                                  </RowActions>
                              );
                          },
                      },
                  ]
                : []),
        ]);
    }, [t, tAccess, tenantHref, push, teamName, initiativeName, affordances, templates, goals, rates, send, revalidate, toast]);

    const saveAsTemplate = async (): Promise<string | null> => {
        const project = savingAsTemplate;
        if (!project) return null;
        const value = templateName.trim();
        if (!value) return t('common.nameRequired');
        try {
            await send('POST', SETTINGS_PATHS.projectTemplates, { fromProjectId: project.id, name: value, includeItems, ...(confirmPrivate ? { confirmPrivate } : {}) });
            await revalidate(SETTINGS_PATHS.projectTemplates, SETTINGS_PATHS.projectTemplatesAll);
            toast.success(t('projects.savedAsTemplate', { name: value }));
            return null;
        } catch (err) {
            // Made private since this list was read: the question belongs in the dialog now.
            if (refusalReasonOf(err) === 'TEMPLATE_OF_PRIVATE_PROJECT') setSavingAsTemplate({ ...project, isPrivate: true });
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
    const saveInitiative = async (): Promise<string | null> => {
        const project = linking;
        if (!project) return null;
        try {
            // Taken off one a moment ago: that would be sent after this and clear it.
            takeBackRemoval(GOAL_PATHS.projectInitiative(project.id));
            await send('PUT', GOAL_PATHS.projectInitiative(project.id), { initiativeId: initiativeId || null });
            await revalidate(SETTINGS_PATHS.projects);
            toast.success(t('projects.initiativeSaved', { name: project.name }));
            return null;
        } catch (err) {
            return refusalText(err, t('common.failed'));
        }
    };
    const initiativeOptions: ComboboxOption[] = [
        { value: '', label: t('projects.noInitiative') },
        ...(initiativeList?.initiatives ?? []).map((x) => ({ value: x.id, label: x.name })),
        // Archived or deleted since: shown as the project's choice, never offered to another.
        ...(linking?.initiativeId && !initiativeName.has(linking.initiativeId) ? [{ value: linking.initiativeId, label: t('projects.initiativeUnavailable') }] : []),
    ];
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

    const remove = async (): Promise<string | null> => {
        const project = deleting;
        if (!project) return null;
        try {
            await send('DELETE', SETTINGS_PATHS.project(project.id));
            await revalidate(SETTINGS_PATHS.projects, SETTINGS_PATHS.deletedProjects);
            toast.success(t('projects.deletedToast', { name: project.name, days: DELETED_DAYS }));
            return null;
        } catch (err) {
            return refusalText(err, t('common.failed'));
        }
    };

    if (showDeleted) return <DeletedProjectsView onBack={() => setShowDeleted(false)} />;

    return (
        <EntityListPage<SettingsProject>
            header={{
                title: t('projects.title'),
                description: t('projects.description'),
                back,
                actions:
                    affordances.createProject || affordances.archiveProject ? (
                        <div className="flex flex-wrap items-center gap-tight">
                            {affordances.archiveProject && <Button id="pm-deleted-projects-btn" variant="ghost" text={t('projects.deleted.open')} onClick={() => setShowDeleted(true)} />}
                            {affordances.createProject && (
                                <Button id="pm-new-project-btn" variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('projects.create')} onClick={() => setCreating(true)} />
                            )}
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
                emptyState: t('projects.empty'),
                resourceName: (plural: boolean) => (plural ? t('projects.resourcePlural') : t('projects.resource')),
                'data-testid': 'pm-settings-projects-table',
            }}
        >
            {timeOf && <ProjectTimeDialog projectId={timeOf.id} projectName={timeOf.name} onClose={() => setTimeOf(null)} />}
            <ProjectCreateDialog
                open={creating}
                onOpenChange={setCreating}
                teamsHref={tenantHref(PM_SETTINGS_PAGES.teams)}
                offerInitiative={goals.view}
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
                submitDisabled={savingAsTemplate?.isPrivate === true && !confirmPrivate}
                onSubmit={saveAsTemplate}
            >
                <FormField label={t('projectTemplates.name')} required>
                    <Input id="pm-template-name-input" value={templateName} onChange={(e) => setTemplateName(e.target.value)} maxLength={TEMPLATE_LIMITS.nameLength} />
                </FormField>
                <FormField label={t('projects.includeItems')} description={t('projects.includeItemsHint')}>
                    <Switch id="pm-template-include-items" checked={includeItems} onCheckedChange={setIncludeItems} aria-label={t('projects.includeItems')} />
                </FormField>
                {savingAsTemplate?.isPrivate && (
                    <FormField label={t('projects.templateOfPrivate')} description={t('projects.templateOfPrivateHint')} required>
                        <Checkbox id="pm-template-of-private" checked={confirmPrivate} onCheckedChange={(on) => setConfirmPrivate(on === true)} aria-label={t('projects.templateOfPrivate')} />
                    </FormField>
                )}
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
            <SettingsFormModal
                open={linking !== null}
                onOpenChange={(v) => !v && setLinking(null)}
                title={t('projects.changeInitiativeTitle', { name: linking?.name ?? '' })}
                submitLabel={t('common.save')}
                onSubmit={saveInitiative}
            >
                <FormField label={t('projects.initiative')} description={t('projects.initiativeHint')}>
                    <Combobox
                        id="pm-project-change-initiative-input"
                        selected={initiativeOptions.find((o) => o.value === initiativeId) ?? null}
                        setSelected={(o) => o && setInitiativeId(o.value)}
                        options={initiativeOptions}
                        caret
                    />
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
            <TypedConfirmModal
                open={deleting !== null}
                onOpenChange={(v) => !v && setDeleting(null)}
                tone="danger"
                title={t('projects.deleteTitle', { name: deleting?.name ?? '' })}
                body={t('projects.deleteBody', { days: DELETED_DAYS })}
                word={deleting?.keyPrefix ?? ''}
                fieldLabel={t('projects.archiveTypeToConfirm', { prefix: deleting?.keyPrefix ?? '' })}
                confirmLabel={tm('pm.settings.projects.deleteConfirm')}
                onConfirm={remove}
            />
            {fieldsOf && (
                <CustomFieldsManager projectId={fieldsOf.id} projectName={fieldsOf.name} open onOpenChange={(open) => !open && setFieldsOf(null)} />
            )}
        </EntityListPage>
    );
}
