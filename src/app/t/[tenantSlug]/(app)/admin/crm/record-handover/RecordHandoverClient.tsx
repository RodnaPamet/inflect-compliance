'use client';

/**
 * Hand over the private CRM records of somebody who left (owner decision,
 * 2027-01-01). Each former member who still owns private records is listed
 * with how many; a sales manager chooses who takes them over and confirms.
 * The records stay private, now the new owner's. The server moves them in
 * batches, so the page asks again while it answers `more`, then reads the
 * list again. A refusal reads the list again too, because it is what changed.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { UserCombobox } from '@/components/ui/user-combobox';
import { apiGet } from '@/lib/api-client';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { CrmDepartedOwner, CrmDepartedOwners, CrmHandoverResult } from '@/app-layer/usecases/crm/record-handover';

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };

/** Batches the page asks for before it stops and says more remains. */
const MAX_ROUNDS = 50;

export function RecordHandoverClient({ initial, tenantSlug }: { initial: CrmDepartedOwners; tenantSlug: string }) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [list, setList] = useState<CrmDepartedOwners>(initial);
    const [targets, setTargets] = useState<Record<string, string | null>>({});
    const [confirming, setConfirming] = useState<CrmDepartedOwner | null>(null);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);

    async function reread(): Promise<void> {
        try {
            setList(await apiGet<CrmDepartedOwners>(apiUrl('/admin/crm/record-handover')));
        } catch {
            setNotice({ variant: 'error', text: t('crm.common.loadFailed') });
        }
    }

    async function handOver(owner: CrmDepartedOwner, toUserId: string) {
        setBusy(true);
        setNotice(null);
        const total = { accounts: 0, people: 0, deals: 0, tasks: 0 };
        let more = true;
        let failed: string | null = null;
        for (let round = 0; more && round < MAX_ROUNDS; round++) {
            const result = await crmSend<CrmHandoverResult>(
                apiUrl('/admin/crm/record-handover'),
                'POST',
                { fromUserId: owner.userId, toUserId },
                t('crm.settings.saveFailed'),
            );
            if (!result.ok) {
                failed = result.message;
                break;
            }
            total.accounts += result.body.accounts;
            total.people += result.body.people;
            total.deals += result.body.deals;
            total.tasks += result.body.tasks;
            more = result.body.more;
        }
        if (failed) setNotice({ variant: 'error', text: failed });
        else if (more) setNotice({ variant: 'warning', text: t('crm.settings.recordHandover.moreRemains', total) });
        else setNotice({ variant: 'success', text: t('crm.settings.recordHandover.done', total) });
        setTargets((all) => ({ ...all, [owner.userId]: null }));
        await reread();
        setBusy(false);
    }

    const nameOf = (owner: CrmDepartedOwner) => owner.name ?? t('crm.settings.recordHandover.unnamed');

    return (
        <div className="space-y-section">
            {notice && (
                <InlineNotice variant={notice.variant} id="crm-record-handover-notice">
                    {notice.text}
                </InlineNotice>
            )}
            {list.owners.length === 0 ? (
                <EmptyState
                    title={t('crm.settings.recordHandover.emptyTitle')}
                    description={t('crm.settings.recordHandover.emptyBody')}
                />
            ) : (
                <div className="space-y-default" id="crm-record-handover-owners">
                    {list.owners.map((owner) => (
                        <Card key={owner.userId} className="space-y-default" id={`crm-record-handover-${owner.userId}`}>
                            <div className="space-y-tight">
                                <Heading level={3}>{nameOf(owner)}</Heading>
                                <p className="text-sm text-content-muted">
                                    {t('crm.settings.recordHandover.counts', {
                                        accounts: owner.privateAccounts,
                                        people: owner.privatePeople,
                                        deals: owner.deals,
                                    })}
                                </p>
                            </div>
                            <div className="flex flex-wrap items-end gap-compact">
                                <FormField label={t('crm.settings.recordHandover.to')} className="min-w-0 flex-1">
                                    <UserCombobox
                                        tenantSlug={tenantSlug}
                                        id={`crm-record-handover-to-${owner.userId}`}
                                        selectedId={targets[owner.userId] ?? null}
                                        placeholder={t('crm.settings.recordHandover.toPlaceholder')}
                                        onChange={(userId) => setTargets((all) => ({ ...all, [owner.userId]: userId }))}
                                    />
                                </FormField>
                                <Button
                                    variant="secondary"
                                    id={`crm-record-handover-go-${owner.userId}`}
                                    disabled={busy || !targets[owner.userId]}
                                    onClick={() => {
                                        setConfirming(owner);
                                        setConfirmOpen(true);
                                    }}
                                >
                                    {t('crm.settings.recordHandover.handOver')}
                                </Button>
                            </div>
                        </Card>
                    ))}
                    {list.truncated && <p className="text-xs text-content-subtle">{t('crm.settings.recordHandover.truncated')}</p>}
                </div>
            )}
            <ConfirmDialog
                showModal={confirmOpen}
                setShowModal={setConfirmOpen}
                title={t('crm.settings.recordHandover.confirmTitle')}
                description={confirming ? t('crm.settings.recordHandover.confirmBody', { name: nameOf(confirming) }) : ''}
                confirmLabel={t('crm.settings.recordHandover.confirm')}
                cancelLabel={t('crm.common.cancel')}
                onConfirm={() => {
                    const owner = confirming;
                    const to = owner ? targets[owner.userId] : null;
                    setConfirmOpen(false);
                    if (owner && to) void handOver(owner, to);
                }}
            />
        </div>
    );
}
