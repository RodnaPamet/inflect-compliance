'use client';

/** The protocol under чл. 117 a supplier abroad needs: why, and the one that was issued. */
import { FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { BillWire } from '@/lib/erp/bills-ui';
import { SheetSection } from '../../_shared/RecordSheet';
import { useErpT } from '../../_shared/use-erp-ui';
import { ProtocolPanel } from '../_protocol/ProtocolPanel';

export function BillProtocolSection({ bill, canIssue, onIssue, onChanged }: { bill: BillWire; canIssue: boolean; onIssue: () => void; onChanged: () => void }) {
    const t = useErpT();
    return (
        <SheetSection
            id="erp-bill-protocol"
            title={t('erp.bills.protocol.title')}
            hint={t(bill.protocol ? 'erp.bills.protocol.issuedHint' : 'erp.bills.protocol.why')}
            actions={
                canIssue ? (
                    <Button variant="secondary" icon={<FileText />} onClick={onIssue} id="erp-bill-protocol-issue">
                        {t('erp.bills.protocol.issue')}
                    </Button>
                ) : undefined
            }
        >
            {bill.protocol && <ProtocolPanel protocolId={bill.protocol.id} onChanged={onChanged} />}
        </SheetSection>
    );
}
