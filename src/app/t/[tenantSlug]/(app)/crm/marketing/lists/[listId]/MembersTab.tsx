'use client';

/**
 * The people on a list (Inflect Business P09.1b), newest first, or the ones
 * taken off. Each says how they came to be on it: added by hand (which is
 * never consent; the audience still asks for it) or from a consent on
 * record, with its date and policy version. A person since made private is
 * shown as such and never named.
 *
 * Taking somebody off waits five seconds with an Undo before it is sent; it
 * is final once sent (the subscription is stamped, never deleted).
 */
import { useCallback, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToastWithUndo } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../../_shared/crm-ui';
import { LoadMoreFooter } from '../../../_shared/LoadMoreFooter';
import { useCrmList } from '../../../_shared/use-crm-list';
import { useCrmT } from '../../../_shared/use-crm-ui';
import { subscriptionsPath, type MarketingListWire, type SubscriptionWire } from '../../marketing-ui';
import { AddConsentedModal } from './AddConsentedModal';
import { AddPeopleModal } from './AddPeopleModal';

const NO_FIRST_PAGE = { path: '', page: { items: [] as SubscriptionWire[], nextCursor: null } };

export function MembersTab({ list, onChanged }: { list: MarketingListWire; onChanged: () => void }) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const triggerUndoToast = useToastWithUndo();
    const [removed, setRemoved] = useState(false);
    const [adding, setAdding] = useState<'people' | 'consented' | null>(null);
    const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null);
    /** Rows taken off on screen while their Undo window is open. */
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
    const active = list.status === 'ACTIVE';

    const path = subscriptionsPath(list.id, removed);
    const pageAfter = useCallback((cursor: string) => subscriptionsPath(list.id, removed, cursor), [list.id, removed]);
    const members = useCrmList<SubscriptionWire>(path, pageAfter, NO_FIRST_PAGE);
    const rows = members.rows.filter((r) => !hidden.has(r.id));

    const unhide = (id: string) =>
        setHidden((prev) => {
            const next = new Set(prev);
            next.delete(id);
            return next;
        });

    const removeMember = (row: SubscriptionWire) => {
        setNotice(null);
        setHidden((prev) => new Set(prev).add(row.id));
        triggerUndoToast({
            message: t('crm.marketing.members.removedToast'),
            undoMessage: t('crm.marketing.members.undo'),
            action: async () => {
                const result = await crmSend<SubscriptionWire>(
                    apiUrl(`/crm/marketing/subscriptions/${row.id}/remove`),
                    'POST',
                    undefined,
                    t('crm.marketing.members.removeFailed'),
                );
                if (!result.ok) throw new Error(result.message);
                members.reload();
                onChanged();
            },
            undoAction: () => unhide(row.id),
            onError: (error) => {
                unhide(row.id);
                setNotice({ tone: 'error', text: error instanceof Error ? error.message : t('crm.marketing.members.removeFailed') });
            },
        });
    };

    function sourceLine(row: SubscriptionWire): string {
        if (row.source === 'CONSENT' && row.basis) {
            return t('crm.marketing.members.fromConsent', { date: formatDate(row.basis.consentAt), policy: row.basis.policyVersion });
        }
        return t('crm.marketing.members.byHand');
    }

    return (
        <div className="space-y-default" id="crm-marketing-members-tab">
            <div className="flex flex-wrap items-center justify-between gap-default">
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('crm.marketing.members.showLabel')}
                    selected={removed ? 'removed' : 'active'}
                    selectAction={(value) => setRemoved(value === 'removed')}
                    options={[
                        { value: 'active', id: 'crm-marketing-members-active', label: t('crm.marketing.members.showActive') },
                        { value: 'removed', id: 'crm-marketing-members-removed', label: t('crm.marketing.members.showRemoved') },
                    ]}
                />
                {active && (
                    <div className="flex flex-wrap gap-compact">
                        <Button
                            variant="secondary"
                            onClick={() => {
                                setNotice(null);
                                setAdding('consented');
                            }}
                            id="crm-marketing-members-add-consented"
                        >
                            {t('crm.marketing.members.addConsented')}
                        </Button>
                        <Button
                            variant="secondary"
                            icon={<Plus />}
                            onClick={() => {
                                setNotice(null);
                                setAdding('people');
                            }}
                            id="crm-marketing-members-add"
                        >
                            {t('crm.marketing.members.addPeople')}
                        </Button>
                    </div>
                )}
            </div>
            <p className="text-xs text-content-muted">{t('crm.marketing.members.consentNote')}</p>
            {notice && (
                <InlineNotice variant={notice.tone} id="crm-marketing-members-notice">
                    {notice.text}
                </InlineNotice>
            )}
            {members.failed && (
                <InlineNotice variant="error" id="crm-marketing-members-error">
                    {t('crm.common.loadFailed')}
                </InlineNotice>
            )}
            {!members.failed && rows.length === 0 ? (
                <p className="text-sm text-content-muted" id="crm-marketing-members-empty">
                    {t(removed ? 'crm.marketing.members.removedNone' : 'crm.marketing.members.activeNone')}
                </p>
            ) : (
                <ul className="space-y-tight" id="crm-marketing-members">
                    {rows.map((row) => (
                        <ShadedRow as="li" key={row.id} className="flex flex-wrap items-center justify-between gap-compact text-sm" data-subscription={row.id}>
                            <div className="min-w-0 space-y-tight">
                                <p className={row.restricted ? 'italic text-content-muted' : 'font-medium text-content-default'}>
                                    {row.personName ?? t('crm.marketing.members.privatePerson')}
                                </p>
                                <p className="text-xs text-content-muted">
                                    {t(`crm.marketing.language.${row.language}`)} · {sourceLine(row)} ·{' '}
                                    {row.removedAt
                                        ? t('crm.marketing.members.removedOn', { date: formatDate(row.removedAt) })
                                        : t('crm.marketing.members.addedOn', { date: formatDate(row.subscribedAt) })}
                                </p>
                            </div>
                            {active && row.status === 'ACTIVE' && (
                                <Button variant="ghost" size="sm" onClick={() => removeMember(row)} id={`crm-marketing-member-remove-${row.id}`}>
                                    {t('crm.marketing.members.remove')}
                                </Button>
                            )}
                        </ShadedRow>
                    ))}
                </ul>
            )}
            <LoadMoreFooter list={members} id="crm-marketing-members-more" />
            {adding === 'people' && (
                <AddPeopleModal
                    list={list}
                    onClose={() => setAdding(null)}
                    onAdded={() => {
                        members.reload();
                        onChanged();
                    }}
                />
            )}
            {adding === 'consented' && (
                <AddConsentedModal
                    list={list}
                    onClose={() => setAdding(null)}
                    onAdded={(added) => {
                        setAdding(null);
                        members.reload();
                        onChanged();
                        setNotice({ tone: added > 0 ? 'success' : 'info', text: t('crm.marketing.members.consentedAdded', { count: added }) });
                    }}
                />
            )}
        </div>
    );
}
