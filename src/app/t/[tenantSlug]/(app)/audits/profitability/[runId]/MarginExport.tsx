'use client';

/**
 * A MARGIN'S TWO FILES (Infleqt Audit 8e): the Excel file with every product, and the
 * profitability report as a PDF. Each is fetched, so a refusal is said in words and never saved
 * as a file.
 */
import { useState } from 'react';
import { FileSpreadsheet, FileText } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { exportRefusalReason, fileNameOf } from '@/components/evidence-requests/ExportExcelButton';
import { saveBlob } from '@/lib/save-blob';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { runPath } from '../../inventory/valuation/_components/valuation-ui';
import { useMarginWords } from '../_components/margin-ui';

const EXPORT_MS = 120_000;
const FILES = [
    { kind: 'excel', path: 'export', fallback: 'margin.xlsx', Icon: FileSpreadsheet },
    { kind: 'pdf', path: 'report', fallback: 'margin.pdf', Icon: FileText },
] as const;

export function ExportMargin({ runId }: { runId: string }) {
    const words = useMarginWords();
    const { t } = words;
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [busy, setBusy] = useState<(typeof FILES)[number]['kind'] | null>(null);
    async function download({ kind, path, fallback }: (typeof FILES)[number]) {
        setBusy(kind);
        try {
            const res = await fetch(apiUrl(`${runPath(runId)}/${path}`), { signal: AbortSignal.timeout(EXPORT_MS) });
            if (!res.ok) {
                const reason = exportRefusalReason(await res.json().catch(() => null));
                const why = words.refusal({ status: res.status, details: reason === null ? undefined : { reason } });
                toast.error(reason !== null || res.status === 404 ? t(`result.${kind}Refused`, { why }) : t(`result.${kind}Failed`));
                return;
            }
            saveBlob(await res.blob(), fileNameOf(res.headers.get('Content-Disposition'), fallback));
        } catch {
            toast.error(t(`result.${kind}Failed`));
        } finally {
            setBusy(null);
        }
    }
    return (
        <>
            {FILES.map((file) => (
                <Button
                    key={file.kind}
                    variant="secondary"
                    size="sm"
                    onClick={() => void download(file)}
                    loading={busy === file.kind}
                    disabled={busy !== null}
                    id={`margin-export-${file.kind}`}
                    icon={<file.Icon className="size-4" aria-hidden="true" />}
                >
                    {t(`result.${file.kind}`)}
                </Button>
            ))}
        </>
    );
}
