'use client';

/**
 * Ending a guest's access to a project, and taking back an invitation that waits
 * (Islestone module 8.4g). What an end takes off them is read from the server before the
 * button can be pressed, and so is that it is their last project, with which they leave
 * the workspace.
 */
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

import { accessRefusal } from '@/components/pm/projects/access/access-data';
import { LineList, useHeldLines } from '@/components/pm/projects/access/AccessEnds';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/hooks';
import { Skeleton } from '@/components/ui/skeleton';
import type { GuestEnds, WaitingGuestData } from '@/lib/pm/guests/types';
import { HELD_AS } from '@/lib/pm/projects/access';

import { useProjectGuestWrites } from './guest-data';
import type { DialogProps } from './GuestDialogs';

/** End a guest's access: what they hold there and lose, then the act. */
export function EndAccessDialog({ project, guest, onClose }: DialogProps & { guest: { userId: string; name: string } }) {
    const t = useTranslations('modules.pm.guests');
    const tEnds = useTranslations('modules.pm.projectAccess.ends');
    const toast = useToast();
    const writes = useProjectGuestWrites(project.id);
    const heldLines = useHeldLines();
    const [read, setRead] = useState<{ ends: GuestEnds | null; failed: string | null }>({ ends: null, failed: null });
    const { ends: readEnds } = writes;
    useEffect(() => {
        let live = true;
        readEnds(guest.userId).then(
            (ends) => live && setRead({ ends, failed: null }),
            (err) => live && setRead({ ends: null, failed: accessRefusal(err, t('end.previewFailed')) }),
        );
        return () => {
            live = false;
        };
    }, [readEnds, guest.userId, t]);
    const held = read.ends ? heldLines(read.ends.held, HELD_AS) : [];
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={t('end.title', { name: guest.name, project: project.name })}
            description={t('end.says')}
            submitLabel={t('end.submit')}
            submitDisabled={read.ends === null}
            onSubmit={async () => {
                try {
                    const { ends } = await writes.end(guest.userId);
                    toast.success(t(ends.leavesWorkspace ? 'end.doneLeft' : 'end.done', { name: guest.name, project: project.name }));
                    return null;
                } catch (err) {
                    return accessRefusal(err, t('end.failed'));
                }
            }}
        >
            {read.failed && (
                <p role="alert" className="text-sm text-content-error">
                    {read.failed}
                </p>
            )}
            {!read.failed && !read.ends && (
                <div role="status" aria-busy="true" className="space-y-tight">
                    <span className="sr-only">{t('end.reading')}</span>
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-4 w-full" />
                </div>
            )}
            {read.ends?.leavesWorkspace && <p className="text-sm font-medium">{t('end.last')}</p>}
            {held.length > 0 && (
                <div className="space-y-tight text-sm" data-testid="pm-guest-ends">
                    <p>{tEnds('takenOff')}</p>
                    <LineList lines={held} />
                </div>
            )}
        </SettingsFormModal>
    );
}

export function WithdrawInvitationDialog({ project, invite, onClose }: DialogProps & { invite: WaitingGuestData }) {
    // From the catalogue's root, as the destructive-vocabulary guard reads the button's words.
    const tm = useTranslations('modules');
    const toast = useToast();
    const writes = useProjectGuestWrites(project.id);
    const withdraw = async () => {
        try {
            await writes.withdraw(invite.inviteId);
            toast.success(tm('pm.guests.withdraw.done'));
        } catch (err) {
            toast.error(accessRefusal(err, tm('pm.guests.withdraw.failed')));
        }
    };
    return (
        <ConfirmDialog
            showModal
            setShowModal={(open) => !(typeof open === 'function' ? open(true) : open) && onClose()}
            tone="danger"
            title={tm('pm.guests.withdraw.title', { email: invite.email })}
            description={tm('pm.guests.withdraw.says')}
            confirmLabel={tm('pm.guests.withdraw.submit')}
            onConfirm={withdraw}
        />
    );
}
