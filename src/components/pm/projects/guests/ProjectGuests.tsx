'use client';

/**
 * The guests of one project, on its page about people (Islestone module 8.4g): who they
 * are and what they may do, to everybody who sees the project; and to whoever may let
 * people in, the invitations that wait and the acts. While guests are off, the list says
 * so, and who can turn them on: an Owner, or whoever runs a deployment that has none. It
 * can still be made shorter: ending access waits for no switch.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import type { ProjectGuestData, ProjectGuestsData, WaitingGuestData } from '@/lib/pm/guests/types';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';

import { useProjectGuests } from './guest-data';
import { EndAccessDialog, WithdrawInvitationDialog } from './EndGuestDialogs';
import { ChangeLevelDialog, InviteGuestDialog } from './GuestDialogs';

type Asking = { kind: 'invite' } | { kind: 'change' | 'end'; guest: ProjectGuestData } | { kind: 'withdraw'; invite: WaitingGuestData };

export function ProjectGuests({ project, initial, open }: { project: { id: string; name: string }; initial: ProjectGuestsData; /** Whether this deployment has guests. */ open: boolean }) {
    const t = useTranslations('modules.pm.guests');
    const { data } = useProjectGuests(project.id, initial);
    const { on, guests, waiting, canManage, levels, firms } = data ?? initial;
    const [asking, setAsking] = useState<Asking | null>(null);
    const nameOf = (g: ProjectGuestData) => g.name ?? g.email ?? t('list.someone');
    const dialog = { project, onClose: () => setAsking(null) };
    const listed = guests.length + waiting.length > 0;
    const off = open ? (listed ? 'list.offWorkspace' : 'list.offNobody') : listed ? 'list.closedListed' : 'list.closedNobody';
    // Nobody is one, and the reader could change nothing about it.
    if (guests.length === 0 && waiting.length === 0 && !canManage) return null;

    return (
        <section aria-labelledby="pm-project-guests-heading" className="space-y-default" data-testid="pm-project-guests">
            <div className="flex flex-wrap items-start justify-between gap-default">
                <div className="min-w-0 max-w-prose space-y-tight">
                    <Heading level={2} id="pm-project-guests-heading">
                        {t('list.heading')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('list.says')}</p>
                </div>
                {levels.length > 0 && <Button variant="secondary" text={t('invite.action')} onClick={() => setAsking({ kind: 'invite' })} />}
            </div>
            {!on && <InlineNotice variant="info">{t(off)}</InlineNotice>}
            {on && guests.length === 0 && <p className="text-sm text-content-muted">{t('list.empty')}</p>}
            {guests.length > 0 && (
                <ul aria-label={t('list.label')} className="divide-y divide-border-subtle rounded-md border border-border-subtle">
                    {guests.map((g) => (
                        <li key={g.userId} className="flex flex-wrap items-center justify-between gap-tight p-default text-sm">
                            <div className="min-w-0 space-y-tight">
                                <p className="flex flex-wrap items-center gap-tight">
                                    <span className="font-medium wrap-anywhere">{nameOf(g)}</span>
                                    {g.firm && <span className="text-content-muted wrap-anywhere">{g.firm}</span>}
                                    <StatusBadge variant="neutral" icon={null} size="sm">
                                        {t(`level.${g.level}`)}
                                    </StatusBadge>
                                    {g.isAway && (
                                        <StatusBadge variant="neutral" icon={null} size="sm">
                                            {t('list.away')}
                                        </StatusBadge>
                                    )}
                                </p>
                                {g.name && g.email && <p className="text-content-muted wrap-anywhere">{g.email}</p>}
                                <p className="text-content-muted">{g.addedBy ? t('list.sinceBy', { date: formatDate(g.since), name: g.addedBy }) : t('list.since', { date: formatDate(g.since) })}</p>
                                {g.isAway && <p className="text-content-muted">{t('list.awayHint')}</p>}
                            </div>
                            {canManage && (
                                <div className="flex flex-wrap items-center gap-tight">
                                    {levels.length > 0 && <Button variant="ghost" size="sm" text={t('change.action')} aria-label={t('change.named', { name: nameOf(g) })} onClick={() => setAsking({ kind: 'change', guest: g })} />}
                                    <Button variant="ghost" size="sm" text={t('end.action')} aria-label={t('end.named', { name: nameOf(g) })} onClick={() => setAsking({ kind: 'end', guest: g })} />
                                </div>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {waiting.length > 0 && (
                <div className="space-y-tight">
                    <Heading level={3}>{t('list.waitingHeading')}</Heading>
                    <ul aria-label={t('list.waitingLabel')} className="divide-y divide-border-subtle rounded-md border border-border-subtle">
                        {waiting.map((w) => (
                            <li key={w.inviteId} className="flex flex-wrap items-center justify-between gap-tight p-default text-sm">
                                <div className="min-w-0 space-y-tight">
                                    <p className="flex flex-wrap items-center gap-tight">
                                        <span className="font-medium wrap-anywhere">{w.email}</span>
                                        {w.firm && <span className="text-content-muted wrap-anywhere">{w.firm}</span>}
                                        <StatusBadge variant="neutral" icon={null} size="sm">
                                            {t(`level.${w.level}`)}
                                        </StatusBadge>
                                    </p>
                                    <p className="text-content-muted">{t('list.expires', { date: formatDate(w.expiresAt) })}</p>
                                    {on && !w.opens && <p className="max-w-prose text-content-warning">{t('list.dead')}</p>}
                                </div>
                                <Button variant="ghost" size="sm" text={t('withdraw.action')} aria-label={t('withdraw.named', { email: w.email })} onClick={() => setAsking({ kind: 'withdraw', invite: w })} />
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {asking?.kind === 'invite' && <InviteGuestDialog {...dialog} levels={levels} firms={firms ?? []} />}
            {asking?.kind === 'change' && <ChangeLevelDialog {...dialog} levels={levels} guest={{ userId: asking.guest.userId, name: nameOf(asking.guest), level: asking.guest.level }} />}
            {asking?.kind === 'end' && <EndAccessDialog {...dialog} guest={{ userId: asking.guest.userId, name: nameOf(asking.guest) }} />}
            {asking?.kind === 'withdraw' && <WithdrawInvitationDialog {...dialog} invite={asking.invite} />}
        </section>
    );
}
