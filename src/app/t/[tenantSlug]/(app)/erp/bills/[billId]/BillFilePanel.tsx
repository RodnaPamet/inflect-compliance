'use client';

/** The file the bill came as, to have beside the figures while they are checked. */
import { Download } from 'lucide-react';
import { formatBytes } from '@/lib/format-bytes';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useLocale } from 'next-intl';
import { buttonVariants } from '@/components/ui/button-variants';
import { ShadedRow } from '@/components/ui/shaded-row';
import { billPath, type BillWire } from '@/lib/erp/bills-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useErpT, useMemberName } from '../../_shared/use-erp-ui';

export function BillFilePanel({ bill }: { bill: BillWire }) {
    const t = useErpT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const nameOf = useMemberName(t('erp.bills.detail.formerMember'));
    return (
        <ShadedRow className="flex flex-wrap items-center justify-between gap-compact p-4" id="erp-bill-file">
            <div className="min-w-0 space-y-tight text-sm">
                <p className="font-medium text-content-default">
                    {t(bill.mimeType === 'application/pdf' ? 'erp.bills.detail.filePdf' : 'erp.bills.detail.fileImage', { size: formatBytes(bill.sizeBytes, locale) })}
                </p>
                <p className="text-content-muted">
                    {t('erp.bills.detail.uploaded', { name: nameOf(bill.uploadedByUserId) ?? t('erp.bills.detail.formerMember'), day: formatDate(bill.createdAt) })}
                </p>
            </div>
            <a href={apiUrl(`${billPath(bill.id)}/file`)} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="erp-bill-file-open">
                <Download aria-hidden="true" className="size-4" />
                {t('erp.bills.detail.openFile')}
            </a>
        </ShadedRow>
    );
}
