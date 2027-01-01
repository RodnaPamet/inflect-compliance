'use client';

/** A protocol of the list, beside it: its facts and PDFs, and the bill it was issued for. */
import Link from 'next/link';
import type { ProtocolWire } from '@/lib/erp/bills-ui';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { RecordSheet } from '../../_shared/RecordSheet';
import { useErpT } from '../../_shared/use-erp-ui';
import { ProtocolPanel } from '../_protocol/ProtocolPanel';

export function ProtocolSheet({ protocol, onClose, onChanged }: { protocol: ProtocolWire; onClose: () => void; onChanged: () => void }) {
    const t = useErpT();
    const href = useTenantHref();
    return (
        <RecordSheet id="erp-protocol-sheet" title={t('erp.bills.protocols.sheetTitle', { number: protocol.documentNumber })} description={protocol.supplier.legalName} failed={false} ready onClose={onClose}>
            <ProtocolPanel protocolId={protocol.id} onChanged={onChanged} />
            <Link href={href(`/erp/bills/${protocol.billId}`)} prefetch={false} className="text-sm text-content-emphasis underline" id="erp-protocol-bill">
                {t('erp.bills.protocols.openBill', { number: protocol.bill.number })}
            </Link>
        </RecordSheet>
    );
}
