'use client';

/**
 * The PM module's settings → Intake (Islestone module A8; Islestone's
 * `IntakeSettings.tsx`, same licensor): per project, whether it takes
 * requests, its notify list (the members a new request rings), the one
 * recipient list it rings beside it (A12g2) and its forms (create, edit, publish,
 * archive, through the builder). The writes are offered only when
 * the server's affordances say so (`intakeAffordances().manage`); a component
 * never checks a role. A published public form (A9b2) offers its link to
 * copy; whether public forms are open on the deployment is asked on the
 * server. So is whether inbound email is (A9c): while it is, the project's
 * email address is turned on here; it is copied, or replaced with a new one
 * after an inline confirmation, and turned off at any time. Blocked senders are
 * listed below the projects (`IntakeBlockedSenders`).
 */
import { useTranslations } from 'next-intl';
import { useState, useSyncExternalStore } from 'react';

import { Heading } from '@inflect/ui/components/ui/typography';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { CopyButton } from '@/components/ui/copy-button';
import { useToast } from '@/components/ui/hooks';
import { Switch } from '@/components/ui/switch';
import { TextLink } from '@/components/ui/text-link';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { usePersonOptions } from '@/components/pm/work-items/data/use-work-config';
import { useAllUsableRecipientLists } from '@/components/pm/recipient-lists/use-recipient-lists';
import { intakeFormPath, projectIntakePath, publicIntakeFormPath } from '@/lib/pm/intake/paths';
import type { IntakeAffordances, IntakeFormData, ProjectIntakeSettings } from '@/lib/pm/intake/types';
import type { RecipientListData } from '@/lib/pm/recipient-lists/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { INTAKE_PATHS, intakeRefusal, useIntakeApi, useIntakeForms, useProjectIntakes } from '@/components/pm/intake/data/intake-data';
import { IntakeBlockedSenders } from './IntakeBlockedSenders';
import { IntakeFormBuilder } from './IntakeFormBuilder';

const noSubscribe = () => () => {};

function ProjectIntakeCard({
    project,
    forms,
    lists,
    canManage,
    publicForms,
    inboundEmail,
}: {
    project: ProjectIntakeSettings;
    forms: IntakeFormData[];
    /** The live recipient lists usable on this project: the workspace's and its own. */
    lists: RecipientListData[];
    canManage: boolean;
    publicForms: boolean;
    inboundEmail: boolean;
}) {
    const t = useTranslations('modules.pm.settings.intake');
    const toast = useToast();
    const tenantHref = useTenantHref();
    const { send } = useIntakeApi();
    // Every choice here is a save of the whole list, so whoever is on it is in it, marked, until taken off.
    const people = usePersonOptions(project.projectId, project.notifyUserIds, project.enabled);
    // A public form's link is this page's own origin; there is none while rendering on the server.
    const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => '');
    const [editing, setEditing] = useState<IntakeFormData | 'new' | null>(null);
    const [confirmRotate, setConfirmRotate] = useState(false);
    const notify = people.options.filter((o) => project.notifyUserIds.includes(o.value));

    const listOptions = [
        { value: '', label: t('recipientListNone') },
        ...lists.map((l) => ({ value: l.id, label: l.projectId ? l.name : t('recipientListWorkspace', { name: l.name }) })),
        // An archived list stays named, and rings nobody until it is restored.
        ...(project.recipientListId && !lists.some((l) => l.id === project.recipientListId) ? [{ value: project.recipientListId, label: t('recipientListArchived') }] : []),
    ];

    const save = async (body: { enabled: boolean; notifyUserIds?: string[]; recipientListId?: string | null; emailEnabled?: boolean }) => {
        try {
            await send('PUT', INTAKE_PATHS.projectIntake(project.projectId), body);
            toast.success(t('saved', { project: project.projectName }));
        } catch (err) {
            toast.error(intakeRefusal(err, t('failed')));
        }
    };
    const rotate = async () => {
        setConfirmRotate(false);
        try {
            await send('POST', INTAKE_PATHS.emailAddress(project.projectId));
            toast.success(t('email.rotated', { project: project.projectName }));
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
                    <ProjectName isPrivate={project.isPrivate}>
                        {project.projectName} ({project.keyPrefix})
                    </ProjectName>
                </Heading>
                <div className="flex items-center gap-tight">
                    {project.enabled && (
                        <TextLink href={tenantHref(projectIntakePath(project.keyPrefix))} tone="underline" className="text-sm">
                            {t('openIntake', { count: project.pendingCount })}
                        </TextLink>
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
                            options={people.isLoading ? undefined : people.options}
                            disabled={!canManage}
                            caret
                            placeholder={t('notifyNone')}
                            buttonProps={{ 'aria-label': t('notifyFor', { project: project.projectName }) }}
                        />
                    </div>
                    <div className="space-y-tight">
                        <Heading level={3}>{t('recipientList')}</Heading>
                        <p className="text-xs text-content-muted">{t('recipientListHint')}</p>
                        <Combobox
                            id={`pm-intake-recipient-list-${project.projectId}`}
                            selected={listOptions.find((o) => o.value === (project.recipientListId ?? '')) ?? null}
                            setSelected={(o) => canManage && o && (o.value || null) !== project.recipientListId && void save({ enabled: true, recipientListId: o.value || null })}
                            options={listOptions}
                            disabled={!canManage}
                            caret
                            buttonProps={{ 'aria-label': t('recipientListFor', { project: project.projectName }) }}
                        />
                    </div>
                    <div className="space-y-tight">
                        <div className="flex flex-wrap items-center justify-between gap-tight">
                            <Heading level={3}>{t('email.title')}</Heading>
                            <div className="flex items-center gap-tight">
                                <Switch
                                    id={`pm-intake-email-${project.projectId}`}
                                    checked={project.emailEnabled}
                                    // Turning it on needs inbound email open on the deployment; off is always allowed.
                                    disabled={!canManage || (!project.emailEnabled && !inboundEmail)}
                                    onCheckedChange={(v) => void save({ enabled: true, emailEnabled: v })}
                                    aria-label={t('email.enabledFor', { project: project.projectName })}
                                />
                                <label htmlFor={`pm-intake-email-${project.projectId}`} className="text-sm text-content-default">
                                    {project.emailEnabled ? t('on') : t('off')}
                                </label>
                            </div>
                        </div>
                        {!inboundEmail && <p className="text-xs text-content-muted">{project.emailEnabled ? t('email.closedOn') : t('email.closed')}</p>}
                        {project.emailAddress && (
                            <div className="flex flex-wrap items-center gap-tight">
                                <code className="break-all rounded-sm bg-bg-subtle px-tight text-sm text-content-emphasis">{project.emailAddress}</code>
                                <CopyButton value={project.emailAddress} label={t('email.copyFor', { project: project.projectName })} successMessage={t('email.copied')} />
                                {canManage &&
                                    (confirmRotate ? (
                                        <span className="flex flex-wrap items-center gap-tight" role="group" aria-label={t('email.rotateConfirmLabel')}>
                                            <span className="text-xs text-content-muted">{t('email.rotateWarning')}</span>
                                            <Button variant="ghost" size="sm" text={t('email.rotateCancel')} onClick={() => setConfirmRotate(false)} />
                                            <Button variant="destructive" size="sm" text={t('email.rotateConfirm')} onClick={() => void rotate()} />
                                        </span>
                                    ) : (
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            text={t('email.rotate')}
                                            aria-label={t('email.rotateFor', { project: project.projectName })}
                                            onClick={() => setConfirmRotate(true)}
                                        />
                                    ))}
                            </div>
                        )}
                        <p className="text-xs text-content-muted">{t('email.hint')}</p>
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
                                            <TextLink href={tenantHref(intakeFormPath(f.id))} tone="underline" className="text-content-emphasis">
                                                {f.name}
                                            </TextLink>
                                        ) : (
                                            <span className="text-content-emphasis">{f.name}</span>
                                        )}{' '}
                                        <span className="text-xs text-content-muted">
                                            {f.access === 'PUBLIC' ? t('accessPublic') : t('accessMembers')} · {f.archived ? t('archived') : f.published ? t('published') : t('draft')} · {t('fieldCount', { count: f.definition.fields.length })}
                                        </span>
                                    </span>
                                    {canManage && (
                                        <span className="flex flex-wrap items-center gap-tight">
                                            {f.access === 'PUBLIC' && f.publicId && f.published && !f.archived && publicForms && (
                                                <CopyButton
                                                    value={`${origin}${publicIntakeFormPath(f.publicId)}`}
                                                    label={t('copyLinkNamed', { name: f.name })}
                                                    successMessage={t('linkCopied')}
                                                    className="pointer-coarse:size-11"
                                                />
                                            )}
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
            {editing && (
                <IntakeFormBuilder
                    open
                    onOpenChange={(v) => !v && setEditing(null)}
                    projectId={project.projectId}
                    form={editing === 'new' ? null : editing}
                    publicForms={publicForms}
                />
            )}
        </section>
    );
}

export function IntakeSettings({
    affordances,
    back,
    publicForms = false,
    inboundEmail = false,
}: {
    affordances: IntakeAffordances;
    back?: PageHeaderBack;
    publicForms?: boolean;
    inboundEmail?: boolean;
}) {
    const t = useTranslations('modules.pm.settings.intake');
    const { data: projects, error, isLoading } = useProjectIntakes(affordances.manage);
    const { data: forms } = useIntakeForms(affordances.manage);
    const { data: lists } = useAllUsableRecipientLists(affordances.manage);
    return (
        <DashboardLayout header={{ title: t('title'), description: t('description'), back }} data-testid="pm-intake-settings">
            {!affordances.manage && <p className="text-sm text-content-muted">{t('readOnly')}</p>}
            {error && <p role="alert">{intakeRefusal(error, t('failed'))}</p>}
            {affordances.manage && !isLoading && (projects ?? []).length === 0 && <p className="text-sm text-content-muted">{t('noProjects')}</p>}
            {(projects ?? []).map((p) => (
                <ProjectIntakeCard
                    key={p.projectId}
                    project={p}
                    forms={(forms ?? []).filter((f) => f.projectId === p.projectId)}
                    lists={(lists ?? []).filter((l) => l.projectId === null || l.projectId === p.projectId)}
                    canManage={affordances.manage}
                    publicForms={publicForms}
                    inboundEmail={inboundEmail}
                />
            ))}
            {affordances.manage && (projects ?? []).length > 0 && <IntakeBlockedSenders projects={projects ?? []} />}
        </DashboardLayout>
    );
}
