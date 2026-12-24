'use client';

/**
 * One CRM account's profile (Inflect Business P03.2b).
 *
 *   Details    the next open task (P05.2), the company identifiers (a claim
 *              until a person verifies it) and the leads the account was
 *              converted from
 *   People     who works there, and in what role
 *   Timeline   what happened to the account, and notes
 *   Deals      the account's deals, each opening on the pipeline board
 *   Documents  no CRM documents yet; the tab says so
 *
 * Changes are offered to somebody the server would let make them:
 * `crm.accounts_manage`, and for a private account being its owner. The page
 * reloads after each change, so what it shows is always the server's.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { StatusBadge } from '@/components/ui/status-badge';
import { DataTable, createColumns } from '@/components/ui/table';
import { useToast } from '@/components/ui/hooks';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { ACCOUNT_STATUS_VARIANT, crmSend, type CrmAccountRow, type CrmTimelineRow, type CrmVisibilityLockValue } from '../../_shared/crm-ui';
import { useCrmHref, useCrmT, useMemberName } from '../../_shared/use-crm-ui';
import { TimelinePanel } from '../../_shared/TimelinePanel';
import { PersonFormModal } from '../../people/PersonFormModal';
import { AccountFormModal } from '../AccountFormModal';
import { AccountDealsPanel } from './AccountDealsPanel';
import { AccountNextTask } from './AccountNextTask';
import type { CrmTaskRow } from '../../tasks/task-ui';
import type { CrmDealRow } from '../../deals/deal-ui';

type TabKey = 'details' | 'people' | 'timeline' | 'deals' | 'documents';

export interface CrmIdentifierRow {
    id: string;
    kind: 'COMPANY_NUMBER' | 'VAT_NUMBER';
    jurisdiction: string;
    value: string;
    verified: boolean;
    verifiedAt: string | null;
}

export interface AccountProfileProps {
    account: CrmAccountRow;
    identifiers: CrmIdentifierRow[];
    people: { personId: string; fullName: string; role: string | null }[];
    convertedFromLeadIds: string[];
    timeline: CrmTimelineRow[];
    timelineCapped: boolean;
    mayEdit: boolean;
    /** Why the reader may not change who sees the account, or null when they may. */
    visibilityLock: CrmVisibilityLockValue | null;
    deals: CrmDealRow[];
    dealsTruncated: boolean;
    /** Holds `crm.deals_manage`: may add a deal for this account. */
    mayCreateDeal: boolean;
    /** Holds `crm.team_manage`: may choose a new deal's owner. */
    mayAssignDeal: boolean;
    /** The earliest open task on the account the reader may see. */
    nextTask: CrmTaskRow | null;
    /** May give a new task on this account to someone else. */
    mayAssignTask: boolean;
}

type PersonRow = AccountProfileProps['people'][number];

export function AccountProfileClient({
    account,
    identifiers,
    people,
    convertedFromLeadIds,
    timeline,
    timelineCapped,
    mayEdit,
    visibilityLock,
    deals,
    dealsTruncated,
    mayCreateDeal,
    mayAssignDeal,
    nextTask,
    mayAssignTask,
}: AccountProfileProps) {
    const t = useCrmT();
    const href = useCrmHref();
    const apiUrl = useTenantApiUrl();
    const router = useRouter();
    const toast = useToast();
    const ownerName = useMemberName(t('crm.common.unknownMember'));
    const [tab, setTab] = useState<TabKey>('details');
    const [editing, setEditing] = useState(false);
    const [addingPerson, setAddingPerson] = useState(false);
    const [busy, setBusy] = useState(false);
    const [idKind, setIdKind] = useState<CrmIdentifierRow['kind']>('COMPANY_NUMBER');
    const [idJurisdiction, setIdJurisdiction] = useState('BG');
    const [idValue, setIdValue] = useState('');

    async function act(path: string, body: unknown, failed: string, done: string): Promise<boolean> {
        setBusy(true);
        const result = await crmSend(apiUrl(path), 'POST', body, failed);
        setBusy(false);
        if (!result.ok) toast.error(result.message);
        else toast.success(done);
        router.refresh();
        return result.ok;
    }

    const kindOptions: ComboboxOption[] = (['COMPANY_NUMBER', 'VAT_NUMBER'] as const).map((k) => ({
        value: k,
        label: t(`crm.accounts.identifierKind.${k}`),
    }));

    const meta: MetaItem[] = [
        {
            kind: 'status',
            label: t('crm.accounts.colStatus'),
            value: t(`crm.accounts.status.${account.status}`),
            variant: ACCOUNT_STATUS_VARIANT[account.status],
            id: 'crm-account-status',
        },
        { label: t('crm.common.visibilityLabel'), value: t(`crm.common.visibility.${account.visibility}`), id: 'crm-account-visibility' },
        { label: t('crm.accounts.colOwner'), value: ownerName(account.ownerUserId) ?? t('crm.common.noOwner') },
        { label: t('crm.accounts.colSource'), value: t(`crm.common.source.${account.source}`) },
        { label: t('crm.accounts.colCreated'), value: formatDate(account.createdAt) },
    ];

    const peopleColumns = useMemo(
        () =>
            createColumns<PersonRow>([
                {
                    id: 'name',
                    header: t('crm.people.field.fullName'),
                    accessorFn: (r) => r.fullName,
                    cell: ({ row }) => (
                        <Link href={href(`crm/people/${row.original.personId}`)} className="font-medium text-content-default hover:underline">
                            {row.original.fullName}
                        </Link>
                    ),
                },
                {
                    id: 'role',
                    header: t('crm.people.field.role'),
                    accessorFn: (r) => r.role ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{row.original.role ?? t('crm.common.notGiven')}</span>,
                },
            ]),
        [t, href],
    );

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('crm.accounts.title'), href: href('crm/accounts') }, { label: account.name }]}
            title={account.name}
            meta={<MetaStrip items={meta} />}
            actions={
                mayEdit ? (
                    <Button variant="secondary" onClick={() => setEditing(true)} id="crm-account-edit">
                        {t('crm.accounts.edit.open')}
                    </Button>
                ) : undefined
            }
            tabs={[
                { key: 'details', label: t('crm.accounts.tabDetails') },
                { key: 'people', label: t('crm.accounts.tabPeople'), count: people.length },
                { key: 'timeline', label: t('crm.common.tabTimeline'), count: timeline.length },
                { key: 'deals', label: t('crm.accounts.tabDeals') },
                { key: 'documents', label: t('crm.accounts.tabDocuments') },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            {tab === 'details' && (
                <div className="space-y-default">
                    <AccountNextTask account={{ id: account.id, name: account.name }} task={nextTask} mayCreate={mayEdit} mayAssign={mayAssignTask} />
                    <Card className="space-y-compact" data-testid="crm-account-identifiers">
                        <Heading level={3}>{t('crm.accounts.identifiersTitle')}</Heading>
                        <p className="text-xs text-content-muted">{t('crm.accounts.identifiersHint')}</p>
                        {identifiers.length === 0 ? (
                            <p className="text-sm text-content-muted">{t('crm.accounts.noIdentifiers')}</p>
                        ) : (
                            <ul className="space-y-tight">
                                {identifiers.map((i) => (
                                    <li key={i.id} className="flex flex-wrap items-center gap-compact text-sm" id={`crm-identifier-${i.id}`}>
                                        <span className="text-content-muted">{t(`crm.accounts.identifierKind.${i.kind}`)}</span>
                                        <span className="font-medium tabular-nums text-content-default">
                                            {i.jurisdiction} {i.value}
                                        </span>
                                        <StatusBadge variant={i.verified ? 'success' : 'neutral'} size="sm">
                                            {i.verified ? t('crm.accounts.verified') : t('crm.accounts.unverified')}
                                        </StatusBadge>
                                        {!i.verified && mayEdit && (
                                            <Button
                                                variant="secondary"
                                                size="xs"
                                                disabled={busy}
                                                id={`crm-identifier-verify-${i.id}`}
                                                onClick={() =>
                                                    void act(`/crm/identifiers/${i.id}/verify`, undefined, t('crm.accounts.verifyFailed'), t('crm.accounts.verifiedDone'))
                                                }
                                            >
                                                {t('crm.accounts.verify')}
                                            </Button>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        )}
                        {mayEdit && (
                            <div className="grid grid-cols-1 items-end gap-compact md:grid-cols-[12rem_6rem_1fr_auto]">
                                <FormField label={t('crm.accounts.field.identifierKind')}>
                                    <Combobox
                                        hideSearch
                                        id="crm-identifier-kind"
                                        options={kindOptions}
                                        selected={kindOptions.find((o) => o.value === idKind) ?? null}
                                        setSelected={(o) => o && setIdKind(o.value as CrmIdentifierRow['kind'])}
                                        matchTriggerWidth
                                        buttonProps={{ className: 'w-full' }}
                                        caret
                                    />
                                </FormField>
                                <FormField label={t('crm.accounts.field.jurisdiction')}>
                                    <Input id="crm-identifier-jurisdiction" value={idJurisdiction} onChange={(e) => setIdJurisdiction(e.target.value)} maxLength={8} />
                                </FormField>
                                <FormField label={t('crm.accounts.field.identifierValue')}>
                                    <Input id="crm-identifier-value" value={idValue} onChange={(e) => setIdValue(e.target.value)} maxLength={64} />
                                </FormField>
                                <Button
                                    variant="secondary"
                                    disabled={busy || !idValue.trim()}
                                    id="crm-identifier-add"
                                    onClick={async () => {
                                        const ok = await act(
                                            `/crm/accounts/${account.id}/identifiers`,
                                            { kind: idKind, jurisdiction: idJurisdiction.trim(), value: idValue.trim() },
                                            t('crm.accounts.identifierFailed'),
                                            t('crm.accounts.identifierAdded'),
                                        );
                                        if (ok) setIdValue('');
                                    }}
                                >
                                    {t('crm.accounts.addIdentifier')}
                                </Button>
                            </div>
                        )}
                    </Card>
                    {convertedFromLeadIds.length > 0 && (
                        <Card className="space-y-compact" data-testid="crm-account-origin">
                            <Heading level={3}>{t('crm.accounts.originTitle')}</Heading>
                            <ul className="space-y-tight text-sm">
                                {convertedFromLeadIds.map((leadId, n) => (
                                    <li key={leadId}>
                                        <Link href={href(`crm/leads/${leadId}`)} className="text-content-default underline" id={`crm-account-origin-${leadId}`}>
                                            {t('crm.accounts.originLead', { n: n + 1 })}
                                        </Link>
                                    </li>
                                ))}
                            </ul>
                        </Card>
                    )}
                </div>
            )}
            {tab === 'people' && (
                <div className="space-y-default">
                    {mayEdit && (
                        <div className="flex justify-end">
                            <Button variant="secondary" onClick={() => setAddingPerson(true)} id="crm-account-add-person">
                                {t('crm.people.new.open')}
                            </Button>
                        </div>
                    )}
                    <DataTable<PersonRow>
                        data={people}
                        columns={peopleColumns}
                        getRowId={(r) => r.personId}
                        data-testid="crm-account-people-table"
                        emptyState={<EmptyState title={t('crm.people.emptyTitle')} description={t('crm.people.emptyDesc')} />}
                    />
                </div>
            )}
            {tab === 'timeline' && (
                <TimelinePanel
                    entries={timeline}
                    capped={timelineCapped}
                    notePath={mayEdit ? `/crm/accounts/${account.id}/timeline` : null}
                    onNoteAdded={() => router.refresh()}
                />
            )}
            {tab === 'deals' && (
                <AccountDealsPanel
                    account={{ id: account.id, name: account.name }}
                    deals={deals}
                    truncated={dealsTruncated}
                    mayCreate={mayCreateDeal}
                    mayAssign={mayAssignDeal}
                    onChanged={() => {
                        toast.success(t('crm.deals.form.created'));
                        router.refresh();
                    }}
                />
            )}
            {tab === 'documents' && (
                <EmptyState title={t('crm.accounts.documentsTitle')} description={t('crm.accounts.documentsDesc')} data-testid="crm-account-documents" />
            )}
            <AccountFormModal
                account={account}
                visibilityLock={visibilityLock}
                open={editing}
                onClose={() => setEditing(false)}
                onDone={() => {
                    setEditing(false);
                    toast.success(t('crm.accounts.edit.done'));
                    router.refresh();
                }}
            />
            <PersonFormModal
                accountId={account.id}
                open={addingPerson}
                onClose={() => setAddingPerson(false)}
                onDone={() => {
                    setAddingPerson(false);
                    toast.success(t('crm.people.new.done'));
                    router.refresh();
                }}
            />
        </EntityDetailLayout>
    );
}
