'use client';

/**
 * Who approves a company's filings (Inflect Business P19): whether a second
 * person is needed, since when, and the change, which is the workspace
 * owner's alone.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { filingApproverPath, type FilingApproverWire } from '@/lib/erp/filing/filing-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { FilingApproverModal } from './FilingApproverModal';
import { SetupSection } from './SetupSection';

export function FilingApproverCard({ bookId, archived }: { bookId: string; archived: boolean }) {
    const t = useTranslations('modules');
    const toast = useToast();
    const read = useTenantSWR<FilingApproverWire>(filingApproverPath(bookId));
    const [changing, setChanging] = useState(false);
    const setting = read.data ?? null;
    const two = setting?.secondApprover ?? true;
    const close = (ok: boolean, message: string) => {
        setChanging(false);
        if (ok) toast.success(message);
        else toast.error(message);
        void read.mutate();
    };
    return (
        <SetupSection
            id="erp-filings-approver"
            title={t('erp.filings.approver.name')}
            description={t('erp.filings.approver.covers')}
            action={
                setting?.can.change && !archived ? (
                    <Button variant="secondary" onClick={() => setChanging(true)} id="erp-filings-approver-edit">
                        {t('erp.filings.approver.change')}
                    </Button>
                ) : undefined
            }
        >
            {!read.error && !setting && <Skeleton className="h-12 w-full" />}
            {read.error && !setting && <InlineNotice variant="error">{t('erp.filings.approver.failed')}</InlineNotice>}
            {setting && (
                <>
                    <div className="flex flex-wrap items-center gap-compact text-sm">
                        <StatusBadge variant={two ? 'success' : 'warning'}>{t(two ? 'erp.filings.approver.two' : 'erp.filings.approver.one')}</StatusBadge>
                        <span className="text-content-default">{t(two ? 'erp.filings.approver.twoHint' : 'erp.filings.approver.oneHint')}</span>
                    </div>
                    {setting.history.length > 0 && (
                        <ul className="space-y-tight text-sm text-content-muted">
                            {setting.history.map((change) => (
                                <li key={change.id}>
                                    {t(change.secondApprover ? 'erp.filings.approver.turnedOn' : 'erp.filings.approver.turnedOff', { at: formatDateTime(change.createdAt) })}
                                </li>
                            ))}
                        </ul>
                    )}
                    {!setting.can.change && <p className="text-sm text-content-muted">{t('erp.filings.approver.ownerOnly')}</p>}
                </>
            )}
            {changing && setting && (
                <FilingApproverModal
                    setting={setting}
                    onClose={() => setChanging(false)}
                    onDone={() => close(true, t('erp.filings.approver.saved'))}
                    onStale={() => close(false, t('erp.filings.refusal.ERP_STALE_VERSION'))}
                />
            )}
        </SetupSection>
    );
}
