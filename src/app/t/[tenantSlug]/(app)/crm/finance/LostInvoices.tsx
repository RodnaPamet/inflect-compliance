'use client';

/**
 * The finance queue's notice that a book holds invoices the restored database
 * does not know (Inflect Business, P13 follow-up), and the dialog that records
 * them again. It renders nothing unless there is one: the server reads the
 * books only while CRM is held after a restore, and answers an empty list
 * otherwise. The read is not repeated on every focus, because it searches
 * every book.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCrmT } from '../_shared/use-crm-ui';
import { LOST_INVOICES_PATH, type LostInvoicesWire } from './finance-ui';
import { RecoverInvoiceModal } from './RecoverInvoiceModal';

export function LostInvoices({ onRecorded }: { onRecorded: (intentId: string) => void }) {
    const t = useCrmT();
    const { data, mutate } = useTenantSWR<LostInvoicesWire>(LOST_INVOICES_PATH, { revalidateOnFocus: false });
    const [open, setOpen] = useState(false);
    if (!data || data.invoices.length === 0) return null;
    return (
        <>
            <InlineNotice variant="warning" id="crm-finance-recovery" title={t('crm.finance.recovery.noticeTitle', { count: data.invoices.length })}>
                <span className="flex flex-wrap items-center gap-compact">
                    <span>{t('crm.finance.recovery.notice')}</span>
                    <Button variant="secondary" size="sm" onClick={() => setOpen(true)} id="crm-finance-recovery-open">
                        {t('crm.finance.recovery.action')}
                    </Button>
                </span>
            </InlineNotice>
            <RecoverInvoiceModal
                lost={data}
                open={open}
                onClose={() => setOpen(false)}
                onStale={() => void mutate()}
                onDone={(intentId) => {
                    setOpen(false);
                    void mutate();
                    onRecorded(intentId);
                }}
            />
        </>
    );
}
