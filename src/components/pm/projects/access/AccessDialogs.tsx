'use client';

/**
 * The acts on who sees a project, each said first (Islestone module 8.4d): make it
 * private to the people one chooses, open it to everybody, take one person out or leave
 * it oneself. Each dialog reads what the change ends (`POST …/access/preview`) and offers
 * the act only once that is on the page. Putting people in ends nothing, so it asks
 * nothing.
 */
import { useTranslations } from 'next-intl';
import { useEffect, useId, useMemo, useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { memberChoice, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Skeleton } from '@/components/ui/skeleton';
import type { ProjectAccessChange, ProjectAccessData, ProjectAccessEnds } from '@/lib/pm/projects/access';
import { useCurrentUserId } from '@/lib/tenant-context-provider';

import { accessRefusal, useProjectAccessWrites } from './access-data';
import { AccessEnds } from './AccessEnds';

/** Choose people for a private project, by name. */
export function PeopleChooser({ id, label, hint, value, exclude, onChange }: { id: string; label: string; hint?: string; value: readonly string[]; exclude: readonly string[]; onChange: (userIds: string[]) => void }) {
    const tChooser = useTranslations('modules.pm.projectAccess');
    const { members, isLoading } = useMembers();
    const options = useMemo<ComboboxOption[]>(
        () => members.filter((m) => !exclude.includes(m.id)).map((m) => ({ value: m.id, label: memberChoice(m) ?? tChooser('someone') })),
        [members, exclude, tChooser],
    );
    return (
        <FormField label={label} description={hint}>
            <Combobox
                id={id}
                multiple
                selected={options.filter((o) => value.includes(o.value))}
                setSelected={(chosen) => onChange(chosen.map((o) => o.value))}
                options={isLoading ? undefined : options}
                caret
                placeholder={tChooser('choosePeople')}
                searchPlaceholder={tChooser('searchPeople')}
                buttonProps={{ 'aria-label': label }}
            />
        </FormField>
    );
}

/** What the change would end, read when the dialog shows it and again when the change is another. */
function useEnds(projectId: string, change: ProjectAccessChange | null): { ends: ProjectAccessEnds | null; failed: string | null } {
    const tEnds = useTranslations('modules.pm.projectAccess');
    const { preview } = useProjectAccessWrites(projectId);
    const [read, setRead] = useState<{ of: string; ends: ProjectAccessEnds | null; failed: string | null } | null>(null);
    const asked = change === null ? null : JSON.stringify(change);
    useEffect(() => {
        if (asked === null) return;
        let live = true;
        preview(JSON.parse(asked) as ProjectAccessChange).then(
            (ends) => live && setRead({ of: asked, ends, failed: null }),
            (err) => live && setRead({ of: asked, ends: null, failed: accessRefusal(err, tEnds('previewFailed')) }),
        );
        return () => {
            live = false;
        };
    }, [asked, preview, tEnds]);
    return read !== null && read.of === asked ? read : { ends: null, failed: null };
}

export interface AccessDialogProps {
    project: { id: string; name: string };
    onClose: () => void;
    /** After the change, with the project as the person sees it now; null once they do not see it. */
    onChanged: (access: ProjectAccessData | null) => void;
}

/** Make a project private: whom to, then what that ends, then the act. */
export function MakePrivateDialog({ project, seesAll, onClose, onChanged }: AccessDialogProps & { /** An Owner is not put in: they see it in any case. */ seesAll: boolean }) {
    const t = useTranslations('modules.pm.projectAccess');
    const toast = useToast();
    const writes = useProjectAccessWrites(project.id);
    const me = useCurrentUserId();
    // Whoever is put in in any case is not offered; an Owner may put themselves in.
    const notOffered = useMemo(() => (seesAll ? [] : [me]), [seesAll, me]);
    const fieldId = useId();
    const [userIds, setUserIds] = useState<string[]>([]);
    const [chosen, setChosen] = useState(false);
    const { ends, failed } = useEnds(project.id, chosen ? { to: 'PRIVATE', userIds } : null);

    if (!chosen) {
        return (
            <SettingsFormModal
                // Another step is another form: the first one's refusal does not follow.
                key="people"
                open
                onOpenChange={(open) => !open && onClose()}
                title={t('make.title', { project: project.name })}
                description={t('make.description')}
                submitLabel={t('make.next')}
                onSubmit={async () => {
                    setChosen(true);
                    return '';
                }}
            >
                <PeopleChooser id={fieldId} label={t('make.people')} hint={t(seesAll ? 'make.peopleHintOwner' : 'make.peopleHint')} value={userIds} exclude={notOffered} onChange={setUserIds} />
            </SettingsFormModal>
        );
    }
    return (
        <SettingsFormModal
            key="ends"
            open
            onOpenChange={(open) => !open && onClose()}
            title={t('make.confirmTitle', { project: project.name })}
            submitLabel={t('make.submit')}
            submitDisabled={ends === null}
            onBack={() => setChosen(false)}
            onSubmit={async () => {
                try {
                    const { access } = await writes.makePrivate(userIds);
                    toast.success(t('make.done', { project: project.name }));
                    onChanged(access);
                    return null;
                } catch (err) {
                    return accessRefusal(err, t('failed'));
                }
            }}
        >
            <Ends ends={ends} failed={failed} goes="private" />
        </SettingsFormModal>
    );
}

/** Open a private project to everybody. */
export function OpenProjectDialog({ project, onClose, onChanged }: AccessDialogProps) {
    const t = useTranslations('modules.pm.projectAccess');
    const toast = useToast();
    const writes = useProjectAccessWrites(project.id);
    const { ends, failed } = useEnds(project.id, OPEN);
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={t('openIt.title', { project: project.name })}
            description={t('openIt.description')}
            submitLabel={t('openIt.submit')}
            submitDisabled={ends === null}
            onSubmit={async () => {
                try {
                    const { access } = await writes.openIt();
                    toast.success(t('openIt.done', { project: project.name }));
                    onChanged(access);
                    return null;
                } catch (err) {
                    return accessRefusal(err, t('failed'));
                }
            }}
        >
            <Ends ends={ends} failed={failed} goes="open" />
        </SettingsFormModal>
    );
}
const OPEN: ProjectAccessChange = { to: 'OPEN' };

/** Take one person out of a private project, or leave it. */
export function TakeOutDialog({ project, person, onClose, onChanged }: AccessDialogProps & { person: { userId: string; name: string; isMe: boolean; isOwner: boolean } }) {
    const t = useTranslations('modules.pm.projectAccess');
    const toast = useToast();
    const writes = useProjectAccessWrites(project.id);
    const { ends, failed } = useEnds(project.id, { to: 'WITHOUT', userId: person.userId });
    const words = person.isMe ? 'leave' : 'takeOut';
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={t(`${words}.title`, { name: person.name, project: project.name })}
            description={person.isOwner ? t('takeOut.ownerStays') : undefined}
            submitLabel={t(`${words}.submit`)}
            submitDisabled={ends === null}
            onSubmit={async () => {
                try {
                    const { access } = await writes.takeOut(person.userId);
                    toast.success(t(`${words}.done`, { name: person.name, project: project.name }));
                    onChanged(access);
                    return null;
                } catch (err) {
                    return accessRefusal(err, t('failed'));
                }
            }}
        >
            <Ends ends={ends} failed={failed} goes="without" />
        </SettingsFormModal>
    );
}

/** Put people in a private project. */
export function AddPeopleDialog({ project, inIt, onClose, onChanged }: AccessDialogProps & { inIt: readonly string[] }) {
    const t = useTranslations('modules.pm.projectAccess');
    const toast = useToast();
    const writes = useProjectAccessWrites(project.id);
    const fieldId = useId();
    const [userIds, setUserIds] = useState<string[]>([]);
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={t('add.title', { project: project.name })}
            description={t('add.description')}
            submitLabel={t('add.submit')}
            submitDisabled={userIds.length === 0}
            onSubmit={async () => {
                try {
                    const { access } = await writes.add(userIds);
                    toast.success(t('add.done', { count: userIds.length }));
                    onChanged(access);
                    return null;
                } catch (err) {
                    return accessRefusal(err, t('failed'));
                }
            }}
        >
            <PeopleChooser id={fieldId} label={t('add.people')} value={userIds} exclude={inIt} onChange={setUserIds} />
        </SettingsFormModal>
    );
}

function Ends({ ends, failed, goes }: { ends: ProjectAccessEnds | null; failed: string | null; goes: 'private' | 'open' | 'without' }) {
    const t = useTranslations('modules.pm.projectAccess');
    if (failed) {
        return (
            <p role="alert" className="text-sm text-content-error">
                {failed}
            </p>
        );
    }
    return ends ? (
        <AccessEnds ends={ends} goes={goes} />
    ) : (
        <div role="status" aria-busy="true" className="space-y-tight">
            <span className="sr-only">{t('reading')}</span>
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-full" />
        </div>
    );
}
