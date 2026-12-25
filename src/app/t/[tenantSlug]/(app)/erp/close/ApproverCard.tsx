'use client';

/**
 * Who approves in this book (Inflect Business P18): whether a second person
 * is needed for its assets, month closes and yearly statements, since when,
 * and the change, which is the workspace owner's alone.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { CloseApproverSettingWire } from '@/lib/erp/close/close-ui';
import { ApproverModal } from './ApproverModal';

export function ApproverCard({
    setting,
    failed,
    archived,
    reread,
}: {
    setting: CloseApproverSettingWire | null;
    failed: boolean;
    /** An archived book takes no change. */
    archived: boolean;
    reread: () => void;
}) {
    const t = useTranslations('modules');
    const toast = useToast();
    const [changing, setChanging] = useState(false);
    const two = setting?.secondApprover ?? true;
    return (
        <Card density="compact" id="erp-close-approver">
            <div className="flex flex-wrap items-start justify-between gap-default">
                <div className="min-w-0 flex-1 space-y-tight">
                    <div className="flex flex-wrap items-center gap-compact">
                        <Heading level={3}>{t('erp.close.approver.name')}</Heading>
                        {setting && (
                            <StatusBadge variant={two ? 'success' : 'warning'}>{t(two ? 'erp.close.approver.two' : 'erp.close.approver.one')}</StatusBadge>
                        )}
                    </div>
                    <p className="text-sm text-content-muted">{t('erp.close.approver.covers')}</p>
                    {setting && <p className="text-sm text-content-default">{t(two ? 'erp.close.approver.twoHint' : 'erp.close.approver.oneHint')}</p>}
                    {setting && setting.history.length > 0 && (
                        <ul className="flex flex-wrap gap-x-default gap-y-tight text-sm text-content-muted">
                            {setting.history.map((change) => (
                                <li key={change.id}>
                                    {t(change.secondApprover ? 'erp.close.approver.turnedOn' : 'erp.close.approver.turnedOff', {
                                        at: formatDateTime(change.createdAt),
                                    })}
                                </li>
                            ))}
                        </ul>
                    )}
                    {setting && !setting.can.change && <p className="text-sm text-content-muted">{t('erp.close.approver.ownerOnly')}</p>}
                </div>
                {setting?.can.change && !archived && (
                    <Button variant="secondary" size="sm" onClick={() => setChanging(true)} id="erp-close-approver-edit">
                        {t('erp.close.approver.change')}
                    </Button>
                )}
            </div>
            {failed && !setting && <InlineNotice variant="error">{t('erp.close.approver.failed')}</InlineNotice>}
            {changing && setting && (
                <ApproverModal
                    setting={setting}
                    onClose={() => setChanging(false)}
                    onDone={() => {
                        setChanging(false);
                        toast.success(t('erp.close.approver.saved'));
                        reread();
                    }}
                    onStale={() => {
                        setChanging(false);
                        toast.error(t('erp.close.refusal.ERP_STALE_VERSION'));
                        reread();
                    }}
                />
            )}
        </Card>
    );
}
