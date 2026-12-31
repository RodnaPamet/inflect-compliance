'use client';

/** The whole valuation as an Excel file (Infleqt Audit 7c): fetched, so a refusal is said in words and not saved as a file. */
import { useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';

import { exportRefusalReason, fileNameOf } from '@/components/evidence-requests/ExportExcelButton';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { saveBlob } from '@/lib/save-blob';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { runPath, useValuationWords } from '../_components/valuation-ui';

const EXPORT_MS = 120_000;

export function ExportValuation({ runId }: { runId: string }) {
    const words = useValuationWords();
    const { t } = words;
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [busy, setBusy] = useState(false);
    async function download() {
        setBusy(true);
        try {
            const res = await fetch(apiUrl(`${runPath(runId)}/export`), { signal: AbortSignal.timeout(EXPORT_MS) });
            if (!res.ok) {
                const reason = exportRefusalReason(await res.json().catch(() => null));
                const why = words.refusal({ status: res.status, details: reason === null ? undefined : { reason } });
                toast.error(reason !== null || res.status === 404 ? t('result.excelRefused', { why }) : t('result.excelFailed'));
                return;
            }
            saveBlob(await res.blob(), fileNameOf(res.headers.get('Content-Disposition'), 'valuation.xlsx'));
        } catch {
            toast.error(t('result.excelFailed'));
        } finally {
            setBusy(false);
        }
    }
    return (
        <Button variant="secondary" size="sm" onClick={() => void download()} loading={busy} disabled={busy} id="valuation-export" icon={<FileSpreadsheet className="size-4" aria-hidden="true" />}>
            {t('result.excel')}
        </Button>
    );
}
