'use client';

/**
 * The one "new project" dialog of the PM module: a team (the first team
 * until the person picks one, also when the teams arrive after the dialog
 * opened), a name and a key prefix, posted to the projects route. The
 * settings page and the Projects page both open it, so the two cannot drift.
 *
 * With no team, the dialog says a project needs one and refuses to submit;
 * it links to the module's Teams settings only when the server handed the
 * link (`teamsHref`, for a holder of `pm_admin.view`), and asks anyone else
 * to ask an admin. Whether the viewer may create a project at all is the
 * caller's server-side answer: this dialog is opened only where it is offered.
 *
 * A Template picker (A7c3b) lists the workspace's live project templates
 * (`GET /pm/project-templates`, which takes the key the create takes), shown
 * while there is one; what a template named and the workspace no longer
 * holds is told after the create.
 *
 * Islestone module A4b: Islestone's `ProjectCreateDialog.tsx`, same licensor,
 * cut to A2's project; A14c adds its due date, A16d an optional Initiative,
 * offered where the page's server side says the reader may read goals
 * (`offerInitiative`) and there is one to choose; 8.4d "Private": seen by whoever makes
 * it, the people chosen here and the Owners, from its first moment.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import Link from '@/components/pm/links';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { PeopleChooser } from '@/components/pm/projects/access/AccessDialogs';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

import { refusalText, type SettingsProject, useInitiatives, useProjectTemplates, useSettingsApi, useTeams } from './settings-data';
import { SettingsFormModal } from './SettingsFormModal';

export function ProjectCreateDialog({
    open,
    onOpenChange,
    onCreated,
    teamsHref,
    offerInitiative = false,
    presetInitiativeId,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Called with the created project before the dialog closes. */
    onCreated: (project: SettingsProject) => void | Promise<void>;
    /** The module's Teams settings, when the server says the viewer may open them. */
    teamsHref?: string;
    /** Offer the Initiative picker: the page's server-side `goalAffordances().view`. */
    offerInitiative?: boolean;
    /** The initiative chosen when the dialog opens (an initiative's page). */
    presetInitiativeId?: string;
}) {
    const t = useTranslations('modules.pm.settings');
    const toast = useToast();
    const { data: teams } = useTeams();
    const { send } = useSettingsApi();
    const [name, setName] = useState('');
    const [teamId, setTeamId] = useState('');
    const [keyPrefix, setKeyPrefix] = useState('');
    const [templateId, setTemplateId] = useState('');
    const [dueDate, setDueDate] = useState<string | null>(null);
    const [initiativeId, setInitiativeId] = useState('');
    const [isPrivate, setIsPrivate] = useState(false);
    const [people, setPeople] = useState<string[]>([]);
    const { data: templates } = useProjectTemplates(open);
    const { data: initiativeList } = useInitiatives(open && offerInitiative);

    // Each opening starts empty: reset on the closed-to-open transition only,
    // never while the person types.
    const [wasOpen, setWasOpen] = useState(open);
    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) {
            setName('');
            setTeamId('');
            setKeyPrefix('');
            setTemplateId('');
            setDueDate(null);
            setInitiativeId(presetInitiativeId ?? '');
            setIsPrivate(false);
            setPeople([]);
        }
    }

    const noTeams = teams !== undefined && teams.length === 0;
    const chosenTeamId = teamId || teams?.[0]?.id || '';
    const teamOptions: ComboboxOption[] = (teams ?? []).map((team) => ({ value: team.id, label: team.name }));
    const templateOptions: ComboboxOption[] = [{ value: '', label: t('projects.noTemplate') }, ...(templates ?? []).map((x) => ({ value: x.id, label: x.name }))];

    const initiatives = initiativeList?.initiatives ?? [];
    const initiativeOptions: ComboboxOption[] = [{ value: '', label: t('projects.noInitiative') }, ...initiatives.map((x) => ({ value: x.id, label: x.name }))];

    const submit = async (): Promise<string | null> => {
        const value = name.trim();
        if (!value) return t('common.nameRequired');
        try {
            const project = await send<SettingsProject & { fromTemplate?: { skipped: string[] } }>('POST', '/pm/projects', {
                teamId: chosenTeamId,
                name: value,
                keyPrefix: keyPrefix.trim().toUpperCase(),
                ...(templateId ? { templateId } : {}),
                ...(dueDate ? { dueDate } : {}),
                ...(initiativeId ? { initiativeId } : {}),
                ...(isPrivate ? { isPrivate, userIds: people } : {}),
            });
            toast.success(t('projects.created', { name: value }));
            const skipped = project.fromTemplate?.skipped ?? [];
            if (skipped.length > 0) toast.warning(t('projects.templateSkipped', { list: skipped.map((x) => x.replace(/^[a-zA-Z]+:/, '')).join(', ') }));
            await onCreated(project);
            return null;
        } catch (err) {
            return refusalText(err, t('common.failed'));
        }
    };

    return (
        <SettingsFormModal
            open={open}
            onOpenChange={onOpenChange}
            title={t('projects.createTitle')}
            submitLabel={t('projects.createSubmit')}
            submitDisabled={noTeams || !chosenTeamId}
            onSubmit={submit}
        >
            {noTeams && (
                <p role="status" className="text-sm text-content-muted">
                    {t('projects.teamNeeded')}{' '}
                    {teamsHref ? (
                        <Link href={teamsHref} className="text-content-emphasis underline">
                            {t('projects.goTeams')}
                        </Link>
                    ) : (
                        t('projects.askAdminForTeam')
                    )}
                </p>
            )}
            <FormField label={t('common.name')} required>
                <Input id="pm-project-name-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
            </FormField>
            <FormField label={t('projects.team')} required>
                <Combobox
                    id="pm-project-team-input"
                    selected={teamOptions.find((o) => o.value === chosenTeamId) ?? null}
                    setSelected={(o) => o && setTeamId(o.value)}
                    options={teamOptions}
                    caret
                />
            </FormField>
            {(templates ?? []).length > 0 && (
                <FormField label={t('projects.template')} description={t('projects.templateHint')}>
                    <Combobox
                        id="pm-project-template-input"
                        selected={templateOptions.find((o) => o.value === templateId) ?? null}
                        setSelected={(o) => o && setTemplateId(o.value)}
                        options={templateOptions}
                        caret
                    />
                </FormField>
            )}
            <FormField label={t('projects.keyPrefix')} description={t('projects.keyPrefixHint')} required>
                <Input
                    id="pm-project-key-prefix-input"
                    value={keyPrefix}
                    onChange={(e) => setKeyPrefix(e.target.value.toUpperCase())}
                    maxLength={10}
                    autoComplete="off"
                    className="font-mono"
                />
            </FormField>
            <FormField label={t('projects.dueDate')} description={t('projects.dueDateHint')}>
                <DatePicker id="pm-project-due-date-input" value={parseYMD(dueDate)} onChange={(d) => setDueDate(toYMD(d))} clearable />
            </FormField>
            {offerInitiative && initiatives.length > 0 && (
                <FormField label={t('projects.initiative')} description={t('projects.initiativeHint')}>
                    <Combobox
                        id="pm-project-initiative-input"
                        selected={initiativeOptions.find((o) => o.value === initiativeId) ?? null}
                        setSelected={(o) => o && setInitiativeId(o.value)}
                        options={initiativeOptions}
                        caret
                    />
                </FormField>
            )}
            <FormField label={t('projects.private')} description={t('projects.privateHint')}>
                <Switch id="pm-project-private-input" checked={isPrivate} onCheckedChange={setIsPrivate} aria-label={t('projects.private')} />
            </FormField>
            {isPrivate && <PeopleChooser id="pm-project-people-input" label={t('projects.privatePeople')} hint={t('projects.privatePeopleHint')} value={people} exclude={[]} onChange={setPeople} />}
        </SettingsFormModal>
    );
}
