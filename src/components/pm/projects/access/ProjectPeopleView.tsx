'use client';

/**
 * Who can see one project (Islestone module 8.4d): `/pm/projects/<key>/people`. An open
 * project says that everybody with a role in Islestone sees it; a private one lists its
 * people, then the Owners who see it without being in it. Whoever sees the project may
 * read the page; the server says who may change it (`canManage`), and anybody in it may
 * leave. Below stand its guests, people of other companies (8.4g; `ProjectGuests`).
 */
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { ProjectGuests } from '@/components/pm/projects/guests/ProjectGuests';
import { WhoMayChange } from '@/components/pm/settings/WhoMayChange';
import type { ProjectGuestsData } from '@/lib/pm/guests/types';
import type { ProjectAccessData, ProjectPersonData } from '@/lib/pm/projects/access';
import { useCurrentUserId, useTenantHref } from '@/lib/tenant-context-provider';

import { useProjectAccess } from './access-data';
import { AddPeopleDialog, MakePrivateDialog, OpenProjectDialog, TakeOutDialog } from './AccessDialogs';
import { PrivateMark } from './PrivateMark';

type Asking = { kind: 'make' | 'open' | 'add' } | { kind: 'without'; person: ProjectPersonData };

export function ProjectPeopleView({
    project,
    access: initial,
    guests,
    guestsOpen,
    isOwner,
    back,
}: {
    project: { id: string; name: string; keyPrefix: string };
    access: ProjectAccessData;
    /** Null where the deployment has no guests, and the project none either. */
    guests: ProjectGuestsData | null;
    /** Whether this deployment has guests. */
    guestsOpen: boolean;
    /** The reader is an Owner in Islestone. */
    isOwner: boolean;
    back?: PageHeaderBack;
}) {
    const t = useTranslations('modules.pm.projectAccess');
    const router = useRouter();
    const tenantHref = useTenantHref();
    const me = useCurrentUserId();
    const { data } = useProjectAccess(project.id, initial);
    const access = data ?? initial;
    const [asking, setAsking] = useState<Asking | null>(null);
    const { isPrivate, canManage, people } = access;
    const nameOf = (p: ProjectPersonData) => p.name ?? p.email;
    const dialog = {
        project,
        onClose: () => setAsking(null),
        onChanged: (now: ProjectAccessData | null) => {
            // Whoever took themselves out sees the project no more, nor this page.
            if (now === null) router.replace(tenantHref('/pm/projects'));
            else router.refresh();
        },
    };

    return (
        <DashboardLayout
            header={{
                title: t('title'),
                description: t('labelOpen', { name: project.name, key: project.keyPrefix }),
                back,
                actions: canManage ? (
                    <div className="flex flex-wrap items-center gap-tight">
                        {isPrivate && <Button variant="secondary" text={t('openIt.action')} onClick={() => setAsking({ kind: 'open' })} />}
                        <Button variant="primary" text={t(isPrivate ? 'add.action' : 'make.action')} onClick={() => setAsking({ kind: isPrivate ? 'add' : 'make' })} />
                    </div>
                ) : undefined,
            }}
            data-testid="pm-project-people"
        >
            <div className="max-w-prose space-y-tight text-sm">
                {isPrivate && <PrivateMark />}
                <p>{t(isPrivate ? 'says.private' : 'says.open')}</p>
                {!canManage && <WhoMayChange className="text-content-muted">{t(isPrivate ? 'says.whoChanges' : 'says.whoMakes')}</WhoMayChange>}
            </div>
            {isPrivate && (
                <ul aria-label={t('listLabel')} className="divide-y divide-border-subtle rounded-md border border-border-subtle">
                    {people.map((p) => (
                        <li key={p.userId} className="flex flex-wrap items-center justify-between gap-tight p-default text-sm">
                            <div className="min-w-0 space-y-tight">
                                <p className="flex flex-wrap items-center gap-tight">
                                    <span className="font-medium wrap-anywhere">{nameOf(p)}</span>
                                    {p.firm && <span className="text-content-muted wrap-anywhere">{p.firm}</span>}
                                    {p.userId === me && <span className="text-content-muted">{t('you')}</span>}
                                    {p.isOwner && <StatusBadge variant="neutral" icon={null} size="sm">{t('owner')}</StatusBadge>}
                                    {p.isAway && <StatusBadge variant="neutral" icon={null} size="sm">{t(p.withoutSeat ? 'noSeat' : 'away')}</StatusBadge>}
                                </p>
                                {p.name && <p className="text-content-muted wrap-anywhere">{p.email}</p>}
                                {!p.isIn && <p className="text-content-muted">{t('seesAsOwner')}</p>}
                                {p.isAway && <p className="text-content-muted">{t(p.withoutSeat ? 'noSeatHint' : 'awayHint')}</p>}
                            </div>
                            {p.isIn && (canManage || p.userId === me) && (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    text={t(p.userId === me ? 'leave.action' : 'takeOut.action')}
                                    aria-label={p.userId === me ? undefined : t('takeOut.named', { name: nameOf(p) })}
                                    onClick={() => setAsking({ kind: 'without', person: p })}
                                />
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {guests && <ProjectGuests project={project} initial={guests} open={guestsOpen} />}
            {asking?.kind === 'make' && <MakePrivateDialog {...dialog} seesAll={isOwner} />}
            {asking?.kind === 'open' && <OpenProjectDialog {...dialog} />}
            {asking?.kind === 'add' && <AddPeopleDialog {...dialog} inIt={people.filter((p) => p.isIn).map((p) => p.userId)} />}
            {asking?.kind === 'without' && <TakeOutDialog {...dialog} person={{ userId: asking.person.userId, name: nameOf(asking.person), isMe: asking.person.userId === me, isOwner: asking.person.isOwner }} />}
        </DashboardLayout>
    );
}
