'use client';

/** The register at a month's end as a CSV file (Inflect Business P18), one row per component. */
import { useTranslations } from 'next-intl';
import { Download } from 'lucide-react';
import { assetExportPath } from '@/lib/erp/assets/register-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export function ExportLink({ bookId, periodCode }: { bookId: string; periodCode: string }) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    return (
        <a
            href={apiUrl(assetExportPath(bookId, periodCode))}
            className="inline-flex min-h-11 md:min-h-9 items-center gap-tight whitespace-nowrap text-sm font-medium text-content-info hover:underline"
            id="erp-assets-export"
        >
            <Download className="size-4" aria-hidden="true" />
            {t('erp.assetRegister.export', { period: periodCode })}
        </a>
    );
}
