'use client';

/** The whole count as an Excel file (Infleqt Audit 7b-2): fetched, so a refusal is said in words and not saved as a file. */
import { useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';

import { fileNameOf } from '@/components/evidence-requests/ExportExcelButton';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { saveBlob } from '@/lib/save-blob';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { countPath, useCountWords } from '../../_components/count-ui';

/** A thousand lines with all that was recorded of each take a while. */
const EXPORT_MS = 120_000;

export function ExportCount({ countId }: { countId: string }) {
    const words = useCountWords();
    const { t } = words;
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [busy, setBusy] = useState(false);
    async function download() {
        setBusy(true);
        try {
            const res = await fetch(apiUrl(`${countPath(countId)}/export`), { signal: AbortSignal.timeout(EXPORT_MS) });
            if (!res.ok) {
                const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
                toast.error(words.refusal(body?.error));
                return;
            }
            saveBlob(await res.blob(), fileNameOf(res.headers.get('Content-Disposition'), 'test-count.xlsx'));
        } catch {
            toast.error(t('results.excelFailed'));
        } finally {
            setBusy(false);
        }
    }
    return (
        <Button variant="secondary" size="sm" onClick={() => void download()} loading={busy} disabled={busy} id="count-export" icon={<FileSpreadsheet className="size-4" aria-hidden="true" />}>
            {t('results.excel')}
        </Button>
    );
}
