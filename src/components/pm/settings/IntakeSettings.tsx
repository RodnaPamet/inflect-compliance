'use client';

/**
 * The PM module's settings → Intake (Islestone module A8; Islestone's
 * `IntakeSettings.tsx`, same licensor, without the project's email address,
 * public form links and blocked senders (A9) and the recipient list (A12)):
 * per project, whether it takes requests, its notify list (the members a new
 * request rings, once the bells arrive with A12) and its forms (create, edit,
 * publish, archive, through the builder). The writes are offered only when
 * the server's affordances say so (`intakeAffordances().manage`); a component
 * never checks a role.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Heading } from '@inflect/ui/components/ui/typography';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { useToast } from '@/components/ui/hooks';
import { Switch } from '@/components/ui/switch';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { intakeFormPath, projectIntakePath } from '@/lib/pm/intake/paths';
import type { IntakeAffordances, IntakeFormData, ProjectIntakeSettings } from '@/lib/pm/intake/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { INTAKE_PATHS, intakeRefusal, useIntakeApi, useIntakeForms, useProjectIntakes } from '@/components/pm/intake/data/intake-data';
import { IntakeFormBuilder } from './IntakeFormBuilder';

function ProjectIntakeCard({ project, forms, canManage }: { project: ProjectIntakeSettings; forms: IntakeFormData[]; canManage: boolean }) {
    const t = useTranslations('modules.pm.settings.intake');
    const toast = useToast();
    const tenantHref = useTenantHref();
    const { send } = useIntakeApi();
    const { members } = useMembers(project.enabled);
    const [editing, setEditing] = useState<IntakeFormData | 'new' | null>(null);
    const memberOptions = members.map((m) => ({ value: m.id, label: memberLabel(m) ?? m.id }));
    const notify = memberOptions.filter((o) => project.notifyUserIds.includes(o.value));

    const save = async (body: { enabled: boolean; notifyUserIds?: string[] }) => {
        try {
            await send('PUT', INTAKE_PATHS.projectIntake(project.projectId), body);
            toast.success(t('saved', { project: project.projectName }));
        } catch (err) {
            toast.error(intakeRefusal(err, t('failed')));
        }
    };
    const setFormState = async (form: IntakeFormData, change: { published?: boolean; archived?: boolean }) => {
        try {
            await send('PATCH', INTAKE_PATHS.form(form.id), change, form.version);
        } catch (err) {
            toast.error(intakeRefusal(err, t('failed')));
        }
    };

    return (
        <section aria-labelledby={`pm-intake-project-${project.projectId}`} className="space-y-default rounded-md border border-border-subtle p-default" data-testid="pm-intake-project">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={2} id={`pm-intake-project-${project.projectId}`}>
                    {project.projectName} ({project.keyPrefix})
                </Heading>
                <div className="flex items-center gap-tight">
                    {project.enabled && (
                        <Link className="text-sm underline" href={tenantHref(projectIntakePath(project.keyPrefix))}>
                            {t('openIntake', { count: project.pendingCount })}
                        </Link>
                    )}
                    <Switch
                        id={`pm-intake-enabled-${project.projectId}`}
                        checked={project.enabled}
                        disabled={!canManage}
                        onCheckedChange={(v) => void save({ enabled: v })}
                        aria-label={t('enabledFor', { project: project.projectName })}
                    />
                    <label htmlFor={`pm-intake-enabled-${project.projectId}`} className="text-sm text-content-default">
                        {project.enabled ? t('on') : t('off')}
                    </label>
                </div>
            </div>
            {project.enabled && (
                <>
                    <div className="space-y-tight">
                        <Heading level={3}>{t('notify')}</Heading>
                        <p className="text-xs text-content-muted">{t('notifyHint')}</p>
                        <Combobox
                            id={`pm-intake-notify-${project.projectId}`}
                            multiple
                            selected={notify}
                            setSelected={(opts) => canManage && void save({ enabled: true, notifyUserIds: opts.map((o) => o.value) })}
                            options={memberOptions}
                            disabled={!canManage}
                            caret
                            placeholder={t('notifyNone')}
                            buttonProps={{ 'aria-label': t('notifyFor', { project: project.projectName }) }}
                        />
                    </div>
                    <div className="space-y-tight">
                        <div className="flex items-center justify-between gap-tight">
                            <Heading level={3}>{t('forms')}</Heading>
                            {canManage && <Button variant="secondary" size="sm" text={t('newForm')} aria-label={t('newFormFor', { project: project.projectName })} onClick={() => setEditing('new')} />}
                        </div>
                        {forms.length === 0 && <p className="text-sm text-content-muted">{t('noForms')}</p>}
                        <ul className="divide-y divide-border-subtle">
                            {forms.map((f) => (
                                <li key={f.id} className="flex flex-wrap items-center justify-between gap-tight py-tight">
                                    <span className="text-sm">
                                        {f.published && !f.archived && f.access === 'MEMBERS' ? (
                                            <Link className="text-content-emphasis underline" href={tenantHref(intakeFormPath(f.id))}>
                                                {f.name}
                                            </Link>
                                        ) : (
                                            <span className="text-content-emphasis">{f.name}</span>
                                        )}{' '}
                                        <span className="text-xs text-content-muted">
                                            {f.archived ? t('archived') : f.published ? t('published') : t('draft')} · {t('fieldCount', { count: f.definition.fields.length })}
                                        </span>
                                    </span>
                                    {canManage && (
                                        <span className="flex flex-wrap gap-tight">
                                            {!f.archived && (
                                                <Button variant="ghost" size="sm" text={t('edit')} aria-label={t('editNamed', { name: f.name })} onClick={() => setEditing(f)} />
                                            )}
                                            {!f.archived && (
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    text={f.published ? t('unpublish') : t('publish')}
                                                    aria-label={f.published ? t('unpublishNamed', { name: f.name }) : t('publishNamed', { name: f.name })}
                                                    onClick={() => void setFormState(f, { published: !f.published })}
                                                />
                                            )}
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                text={f.archived ? t('restore') : t('archive')}
                                                aria-label={f.archived ? t('restoreNamed', { name: f.name }) : t('archiveNamed', { name: f.name })}
                                                onClick={() => void setFormState(f, { archived: !f.archived })}
                                            />
                                        </span>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </div>
                </>
            )}
            {editing && <IntakeFormBuilder open onOpenChange={(v) => !v && setEditing(null)} projectId={project.projectId} form={editing === 'new' ? null : editing} />}
        </section>
    );
}

export function IntakeSettings({ affordances, back }: { affordances: IntakeAffordances; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings.intake');
    const { data: projects, error, isLoading } = useProjectIntakes(affordances.manage);
    const { data: forms } = useIntakeForms(affordances.manage);
    return (
        <DashboardLayout header={{ title: t('title'), description: t('description'), back }} data-testid="pm-intake-settings">
            {!affordances.manage && <p className="text-sm text-content-muted">{t('readOnly')}</p>}
            {error && <p role="alert">{intakeRefusal(error, t('failed'))}</p>}
            {affordances.manage && !isLoading && (projects ?? []).length === 0 && <p className="text-sm text-content-muted">{t('noProjects')}</p>}
            {(projects ?? []).map((p) => (
                <ProjectIntakeCard key={p.projectId} project={p} forms={(forms ?? []).filter((f) => f.projectId === p.projectId)} canManage={affordances.manage} />
            ))}
        </DashboardLayout>
    );
}
