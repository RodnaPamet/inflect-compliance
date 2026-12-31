'use client';

/**
 * One CRM lead (Inflect Business P03.2b).
 *
 *   Details   who enquired and how to reach them, the enquiry, and who owns
 *             the lead; a sales manager moves it to another seller or back
 *             to the review queue
 *   Timeline  what happened to it, and notes
 *
 * The acts are offered only to somebody the server would let do them:
 * qualifying and disqualifying take working the lead, converting also takes
 * managing accounts, assigning takes managing the team. Every act is sent
 * with the version the page read, so a lead changed meanwhile is refused
 * with the server's sentence rather than overwritten; the page then reloads.
 *
 * A converted lead keeps its page and links to the account and person it
 * became, which link back to it.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { UserCombobox } from '@/components/ui/user-combobox';
import { useToast } from '@/components/ui/hooks';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import { LEAD_STATUS_VARIANT, crmSend, leadTitle, type CrmLeadRow, type CrmTimelineRow } from '../../_shared/crm-ui';
import { useCrmHref, useCrmT, useMemberName } from '../../_shared/use-crm-ui';
import { TimelinePanel } from '../../_shared/TimelinePanel';
import { ConvertLeadModal } from './ConvertLeadModal';
import { DisqualifyLeadModal } from './DisqualifyLeadModal';

type TabKey = 'details' | 'timeline';

export interface LeadDetailProps {
    lead: CrmLeadRow;
    timeline: CrmTimelineRow[];
    timelineCapped: boolean;
    /** The account and person it became, when the caller may see them. */
    converted: { accountName: string | null; personName: string | null } | null;
    may: { work: boolean; convert: boolean; assign: boolean };
}

export function LeadDetailClient({ lead, timeline, timelineCapped, converted, may }: LeadDetailProps) {
    const t = useCrmT();
    const href = useCrmHref();
    const apiUrl = useTenantApiUrl();
    const router = useRouter();
    const toast = useToast();
    const { tenantSlug } = useTenantContext();
    const ownerName = useMemberName(t('crm.common.unknownMember'));
    const [tab, setTab] = useState<TabKey>('details');
    const [converting, setConverting] = useState(false);
    const [disqualifying, setDisqualifying] = useState(false);
    const [busy, setBusy] = useState(false);

    const open = lead.status === 'NEW' || lead.status === 'QUALIFIED';
    const title = leadTitle(lead, t('crm.leads.untitled'));

    async function act(path: string, body: unknown, failed: string, done: string) {
        setBusy(true);
        const result = await crmSend(apiUrl(path), 'POST', body, failed);
        setBusy(false);
        if (!result.ok) toast.error(result.message);
        else toast.success(done);
        router.refresh();
    }

    const meta: MetaItem[] = [
        { kind: 'status', label: t('crm.leads.colStatus'), value: t(`crm.leads.status.${lead.status}`), variant: LEAD_STATUS_VARIANT[lead.status], id: 'crm-lead-status' },
        { label: t('crm.leads.colSource'), value: t(`crm.common.source.${lead.source}`) },
        { label: t('crm.leads.colReceived'), value: formatDate(lead.createdAt) },
        { label: t('crm.leads.colOwner'), value: ownerName(lead.ownerUserId) ?? t('crm.leads.unassigned') },
    ];

    const row = (label: string, value: string | null | undefined, id: string) => (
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
            breadcrumbs={[{ label: t('crm.leads.title'), href: href('crm/leads') }, { label: title }]}
            title={title}
            meta={<MetaStrip items={meta} />}
            actions={
                open && may.work ? (
                    <div className="flex flex-wrap gap-compact">
                        {lead.status === 'NEW' && (
                            <Button
                                variant="secondary"
                                disabled={busy}
                                id="crm-lead-qualify"
                                onClick={() =>
                                    void act(`/crm/leads/${lead.id}/qualify`, { version: lead.version }, t('crm.leads.qualifyFailed'), t('crm.leads.qualified'))
                                }
                            >
                                {t('crm.leads.qualify')}
                            </Button>
                        )}
                        <Button variant="secondary" disabled={busy} id="crm-lead-disqualify" onClick={() => setDisqualifying(true)}>
                            {t('crm.leads.disqualify.open')}
                        </Button>
                        {may.convert && (
                            <Button variant="secondary" disabled={busy} id="crm-lead-convert" onClick={() => setConverting(true)}>
                                {t('crm.convert.open')}
                            </Button>
                        )}
                    </div>
                ) : undefined
            }
            tabs={[
                { key: 'details', label: t('crm.leads.tabDetails') },
                { key: 'timeline', label: t('crm.common.tabTimeline'), count: timeline.length },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            {tab === 'details' ? (
                <div className="space-y-default">
                    {lead.status === 'CONVERTED' && (
                        <InlineNotice variant="success" id="crm-lead-converted">
                            <span>{t('crm.leads.convertedOn', { date: lead.convertedAt ? formatDateTime(lead.convertedAt) : '' })} </span>
                            {lead.convertedAccountId && (
                                <Link href={href(`crm/accounts/${lead.convertedAccountId}`)} className="font-medium underline" id="crm-lead-converted-account">
                                    {converted?.accountName ?? t('crm.leads.convertedAccount')}
                                </Link>
                            )}
                            {lead.convertedPersonId && (
                                <>
                                    {' · '}
                                    <Link href={href(`crm/people/${lead.convertedPersonId}`)} className="font-medium underline" id="crm-lead-converted-person">
                                        {converted?.personName ?? t('crm.leads.convertedPerson')}
                                    </Link>
                                </>
                            )}
                        </InlineNotice>
                    )}
                    {lead.status === 'DISQUALIFIED' && (
                        <InlineNotice variant="warning" id="crm-lead-disqualified">
                            {t('crm.leads.disqualifiedBecause', {
                                reason: lead.disqualifiedReason ? t(`crm.leads.disqualifyReason.${lead.disqualifiedReason}`) : '',
                            })}
                        </InlineNotice>
                    )}
                    <Card>
                        <dl className="grid grid-cols-1 gap-x-default gap-y-compact text-sm sm:grid-cols-[minmax(0,12rem)_1fr]">
                            {row(t('crm.leads.field.personName'), lead.personName, 'crm-lead-person')}
                            {row(t('crm.leads.field.companyName'), lead.companyName, 'crm-lead-company')}
                            {row(t('crm.leads.field.email'), lead.emailAddress, 'crm-lead-email')}
                            {row(t('crm.leads.field.phone'), lead.phoneNumber, 'crm-lead-phone')}
                            {row(
                                t('crm.leads.field.companyNumber'),
                                lead.companyNumber ? [lead.companyJurisdiction, lead.companyNumber].filter(Boolean).join(' ') : null,
                                'crm-lead-company-number',
                            )}
                        </dl>
                    </Card>
                    <Card className="space-y-compact">
                        <Heading level={3}>{t('crm.leads.field.enquiry')}</Heading>
                        <p className="whitespace-pre-wrap break-words text-sm text-content-default" id="crm-lead-enquiry">
                            {lead.enquiry?.trim() || <span className="text-content-muted">{t('crm.common.notGiven')}</span>}
                        </p>
                    </Card>
                    {may.assign && open && (
                        <Card className="space-y-compact" data-testid="crm-lead-assign">
                            <Heading level={3}>{t('crm.leads.assignTitle')}</Heading>
                            <p className="text-xs text-content-muted">{t('crm.leads.assignHint')}</p>
                            <UserCombobox
                                tenantSlug={tenantSlug}
                                seatsOf="CRM"
                                id="crm-lead-owner"
                                selectedId={lead.ownerUserId}
                                disabled={busy}
                                placeholder={t('crm.leads.unassigned')}
                                onChange={(userId) =>
                                    void act(
                                        `/crm/leads/${lead.id}/assign`,
                                        { version: lead.version, ownerUserId: userId },
                                        t('crm.leads.assignFailed'),
                                        userId ? t('crm.leads.assigned') : t('crm.leads.returnedToQueue'),
                                    )
                                }
                            />
                        </Card>
                    )}
                </div>
            ) : (
                <TimelinePanel
                    entries={timeline}
                    capped={timelineCapped}
                    notePath={may.work ? `/crm/leads/${lead.id}/timeline` : null}
                    onNoteAdded={() => router.refresh()}
                />
            )}
            <ConvertLeadModal
                lead={lead}
                open={converting}
                onClose={() => setConverting(false)}
                onConverted={(result) => {
                    setConverting(false);
                    toast.success(result.replayed ? t('crm.convert.alreadyConverted') : t('crm.convert.done'));
                    router.push(href(`crm/accounts/${result.accountId}`));
                }}
            />
            <DisqualifyLeadModal
                lead={lead}
                open={disqualifying}
                onClose={() => setDisqualifying(false)}
                onDone={() => {
                    setDisqualifying(false);
                    toast.success(t('crm.leads.disqualify.done'));
                    router.refresh();
                }}
            />
        </EntityDetailLayout>
    );
}
