'use client';

/**
 * Letting a guest into a project and giving them another level (Islestone module 8.4g).
 * The link of an invitation is shown only when no email went out, in the moment it is
 * made. What ends either is `EndGuestDialogs.tsx`.
 */
import { useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';

import { accessRefusal } from '@/components/pm/projects/access/access-data';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { CopyButton } from '@/components/ui/copy-button';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import type { PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
import { FIRM_NAME_MAX, type FirmChoice } from '@/lib/pm/firms/firm';

import { useProjectGuestWrites } from './guest-data';

export interface DialogProps {
    project: { id: string; name: string };
    onClose: () => void;
}

/** What a guest may do, each level with what it opens. */
function LevelChoice({ levels, value, onChange }: { levels: readonly PmGuestLevel[]; value: PmGuestLevel; onChange: (level: PmGuestLevel) => void }) {
    const t = useTranslations('modules.pm.guests');
    const id = useId();
    return (
        <div className="space-y-tight">
            <p id={id} className="text-sm font-medium text-content-default">
                {t('invite.level')}
            </p>
            <RadioGroup value={value} onValueChange={(v) => onChange(v as PmGuestLevel)} aria-labelledby={id}>
                {levels.map((l) => (
                    <div key={l} className="flex items-start gap-tight">
                        <RadioGroupItem id={`${id}-${l}`} value={l} aria-describedby={`${id}-${l}-says`} />
                        <div className="min-w-0">
                            <label htmlFor={`${id}-${l}`} className="text-sm text-content-emphasis">
                                {t(`level.${l}`)}
                            </label>
                            <p id={`${id}-${l}-says`} className="text-xs text-content-muted">
                                {t(`levelSays.${l}`)}
                            </p>
                        </div>
                    </div>
                ))}
            </RadioGroup>
        </div>
    );
}

/** Which firm they are from: one of the workspace's, or a new one by its name. */
function FirmChoiceField({ firms, value, onChange, onCreate }: { firms: readonly FirmChoice[]; value: string | null; onChange: (firmId: string | null) => void; onCreate: (name: string) => Promise<string> }) {
    const t = useTranslations('modules.pm.guests');
    const toast = useToast();
    /** Those made here: the list the page read does not hold them yet. */
    const [made, setMade] = useState<FirmChoice[]>([]);
    const nobody: ComboboxOption = { value: '', label: t('invite.firmNone') };
    const options: ComboboxOption[] = [nobody, ...[...firms.filter((f) => !f.retired), ...made].map((f) => ({ value: f.id, label: f.name }))];
    const chosen = options.find((o) => o.value === (value ?? '')) ?? nobody;
    return (
        <FormField label={t('invite.firm')} description={t('invite.firmHint')}>
            <Combobox
                selected={chosen}
                setSelected={(o) => onChange(o?.value || null)}
                options={options}
                createLabel={(name) => t('invite.firmCreate', { name })}
                onCreate={async (typed) => {
                    const name = typed.trim().slice(0, FIRM_NAME_MAX);
                    if (!name) return false;
                    try {
                        const id = await onCreate(name);
                        setMade((before) => [...before, { id, name }]);
                        onChange(id);
                        return true;
                    } catch (err) {
                        toast.error(accessRefusal(err, t('invite.firmFailed')));
                        return false;
                    }
                }}
                buttonProps={{ 'aria-label': `${t('invite.firm')}: ${chosen.label}` }}
                caret
                matchTriggerWidth
            />
        </FormField>
    );
}

/** Invite somebody by their address, at a level. The least is chosen to begin with. */
export function InviteGuestDialog({ project, levels, firms, onClose }: DialogProps & { levels: readonly PmGuestLevel[]; firms: readonly FirmChoice[] }) {
    const t = useTranslations('modules.pm.guests');
    const toast = useToast();
    const writes = useProjectGuestWrites(project.id);
    const emailId = useId();
    const [email, setEmail] = useState('');
    const [level, setLevel] = useState<PmGuestLevel>(levels[0]!);
    const [firmId, setFirmId] = useState<string | null>(null);
    const [byHand, setByHand] = useState<{ link: string; email: string } | null>(null);
    /** The form closes itself once it was accepted; with a link to send by hand, that follows instead. */
    const linkFollows = useRef(false);
    if (byHand) return <LinkByHand {...byHand} onClose={onClose} />;

    const submit = async (): Promise<string | null> => {
        const to = email.trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return t('invite.emailRequired');
        try {
            const done = await writes.invite(to, level, firmId);
            if (done.did === 'INVITED' && done.link) {
                linkFollows.current = true;
                setByHand({ link: done.link, email: to });
            } else toast.success(done.did === 'ADDED' ? t('invite.added', { email: to, project: project.name }) : t('invite.sent', { email: to }));
            return null;
        } catch (err) {
            return accessRefusal(err, t('invite.failed'));
        }
    };

    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && !linkFollows.current && onClose()}
            title={t('invite.title', { project: project.name })}
            description={t('invite.description')}
            submitLabel={t('invite.submit')}
            onSubmit={submit}
        >
            <FormField label={t('invite.email')} description={t('invite.emailHint')}>
                <Input id={emailId} type="email" autoComplete="off" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
            </FormField>
            <FirmChoiceField firms={firms} value={firmId} onChange={setFirmId} onCreate={writes.createFirm} />
            <LevelChoice levels={levels} value={level} onChange={setLevel} />
        </SettingsFormModal>
    );
}

/** The invitation is made and nobody was told: its link, this once. */
function LinkByHand({ link, email, onClose }: { link: string; email: string; onClose: () => void }) {
    const t = useTranslations('modules.pm.guests');
    return (
        <Modal showModal setShowModal={(open) => !(typeof open === 'function' ? open(true) : open) && onClose()} title={t('invite.linkTitle')} onClose={onClose}>
            <Modal.Header title={t('invite.linkTitle')} description={t('invite.linkSays', { email })} />
            <Modal.Body>
                <div className="flex items-center gap-tight" data-testid="pm-guest-invite-link">
                    <code className="min-w-0 flex-1 break-all rounded-md border border-border-subtle bg-bg-subtle p-tight font-mono text-sm">{link}</code>
                    <CopyButton value={link} label={t('invite.copy')} successMessage={t('invite.copied')} />
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button type="button" variant="primary" text={t('invite.finished')} onClick={onClose} />
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}

/** Give a guest another level. One the workspace no longer gives is not offered, though they may still have it. */
export function ChangeLevelDialog({ project, guest, levels, onClose }: DialogProps & { guest: { userId: string; name: string; level: PmGuestLevel }; levels: readonly PmGuestLevel[] }) {
    const t = useTranslations('modules.pm.guests');
    const toast = useToast();
    const writes = useProjectGuestWrites(project.id);
    const [level, setLevel] = useState<PmGuestLevel>(guest.level);
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={t('change.title', { name: guest.name, project: project.name })}
            submitLabel={t('change.submit')}
            submitDisabled={level === guest.level}
            onSubmit={async () => {
                try {
                    await writes.change(guest.userId, level);
                    toast.success(t('change.done'));
                    return null;
                } catch (err) {
                    return accessRefusal(err, t('change.failed'));
                }
            }}
        >
            <LevelChoice levels={levels} value={level} onChange={setLevel} />
        </SettingsFormModal>
    );
}
