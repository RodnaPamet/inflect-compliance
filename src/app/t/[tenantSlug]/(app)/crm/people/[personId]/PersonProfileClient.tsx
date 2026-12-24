'use client';

/**
 * One CRM person's profile (Inflect Business P03.2b): how to reach them, the
 * accounts they work at, and what happened with them. Changes are offered to
 * somebody the server would let make them: `crm.accounts_manage`, and for a
 * private person their owner. The page reloads after each change.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { useToast } from '@/components/ui/hooks';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { CrmPersonRow, CrmTimelineRow, CrmVisibilityLockValue } from '../../_shared/crm-ui';
import { useCrmHref, useCrmT, useMemberName } from '../../_shared/use-crm-ui';
import { TimelinePanel } from '../../_shared/TimelinePanel';
import { PersonFormModal } from '../PersonFormModal';

type TabKey = 'details' | 'timeline';

export interface PersonProfileProps {
    person: CrmPersonRow;
    accounts: { accountId: string; name: string; role: string | null }[];
    timeline: CrmTimelineRow[];
    timelineCapped: boolean;
    mayEdit: boolean;
    /** Why the reader may not change who sees the person, or null when they may. */
    visibilityLock: CrmVisibilityLockValue | null;
}

export function PersonProfileClient({ person, accounts, timeline, timelineCapped, mayEdit, visibilityLock }: PersonProfileProps) {
    const t = useCrmT();
    const href = useCrmHref();
    const router = useRouter();
    const toast = useToast();
    const ownerName = useMemberName(t('crm.common.unknownMember'));
    const [tab, setTab] = useState<TabKey>('details');
    const [editing, setEditing] = useState(false);

    const meta: MetaItem[] = [
        { label: t('crm.common.visibilityLabel'), value: t(`crm.common.visibility.${person.visibility}`), id: 'crm-person-visibility' },
        { label: t('crm.accounts.colOwner'), value: ownerName(person.ownerUserId) ?? t('crm.common.noOwner') },
        { label: t('crm.accounts.colSource'), value: t(`crm.common.source.${person.source}`) },
        { label: t('crm.accounts.colCreated'), value: formatDate(person.createdAt) },
    ];

    const row = (label: string, value: string | null, id: string) => (
        <>
            <dt className="text-content-muted">{label}</dt>
            <dd className="min-w-0 break-words text-content-default" id={id}>
                {value?.trim() ? value : <span className="text-content-muted">{t('crm.common.notGiven')}</span>}
            </dd>
        </>
    );

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('crm.accounts.title'), href: href('crm/accounts') }, { label: person.fullName }]}
            title={person.fullName}
            meta={<MetaStrip items={meta} />}
            actions={
                mayEdit ? (
                    <Button variant="secondary" onClick={() => setEditing(true)} id="crm-person-edit">
                        {t('crm.people.edit.open')}
                    </Button>
                ) : undefined
            }
            tabs={[
                { key: 'details', label: t('crm.accounts.tabDetails') },
                { key: 'timeline', label: t('crm.common.tabTimeline'), count: timeline.length },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            {tab === 'details' && (
                <div className="space-y-default">
                    <Card>
                        <dl className="grid grid-cols-1 gap-x-default gap-y-compact text-sm sm:grid-cols-[minmax(0,12rem)_1fr]">
                            {row(t('crm.leads.field.email'), person.emailAddress, 'crm-person-email')}
                            {row(t('crm.leads.field.phone'), person.phoneNumber, 'crm-person-phone')}
                        </dl>
                    </Card>
                    <Card className="space-y-compact" data-testid="crm-person-accounts">
                        <Heading level={3}>{t('crm.people.accountsTitle')}</Heading>
                        {accounts.length === 0 ? (
                            <p className="text-sm text-content-muted">{t('crm.people.noAccounts')}</p>
                        ) : (
                            <ul className="space-y-tight text-sm">
                                {accounts.map((a) => (
                                    <li key={a.accountId} className="flex flex-wrap items-baseline gap-compact">
                                        <Link href={href(`crm/accounts/${a.accountId}`)} className="font-medium text-content-default hover:underline" id={`crm-person-account-${a.accountId}`}>
                                            {a.name}
                                        </Link>
                                        {a.role && <span className="text-content-muted">{a.role}</span>}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </Card>
                </div>
            )}
            {tab === 'timeline' && (
                <TimelinePanel
                    entries={timeline}
                    capped={timelineCapped}
                    notePath={mayEdit ? `/crm/people/${person.id}/timeline` : null}
                    onNoteAdded={() => router.refresh()}
                />
            )}
            <PersonFormModal
                person={person}
                visibilityLock={visibilityLock}
                open={editing}
                onClose={() => setEditing(false)}
                onDone={() => {
                    setEditing(false);
                    toast.success(t('crm.people.edit.done'));
                    router.refresh();
                }}
            />
        </EntityDetailLayout>
    );
}
