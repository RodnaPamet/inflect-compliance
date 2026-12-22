'use client';

/**
 * "Export to Excel" on both evidence-request lists (Infleqt Audit 4Un, #6457;
 * owner decisions 156-158). The caller passes the export's address, built from
 * the list's state with `listExportQuery`, so the file holds exactly the
 * requests on screen. The file is fetched, not opened as a link: a refusal (a
 * list too long for one export, nothing left after the filters) is worded in
 * the reader's language rather than saved as a file of JSON. In a page header
 * a phone lists it in the "⋯" menu (`OverflowAction`), running the same export.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FileSpreadsheet, Loader2 } from 'lucide-react';

import { OverflowAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';

/** The refusal reason a failed export carries, if any. Exported for tests. */
export function exportRefusalReason(body: unknown): string | null {
    if (!body || typeof body !== 'object') return null;
    const error = (body as { error?: unknown }).error;
    if (!error || typeof error !== 'object') return null;
    const details = (error as { details?: unknown }).details;
    if (!details || typeof details !== 'object') return null;
    const reason = (details as { reason?: unknown }).reason;
    return typeof reason === 'string' ? reason : null;
}

/** The file name the server gave, else the fallback. Exported for tests. */
export function fileNameOf(disposition: string | null, fallback: string): string {
    const star = disposition?.match(/filename\*=UTF-8''([^;]+)/i);
    if (star) {
        try {
            return decodeURIComponent(star[1]);
        } catch {
            // fall through to the plain name
        }
    }
    return disposition?.match(/filename="?([^";]+)"?/i)?.[1] ?? fallback;
}

export function ExportExcelButton({
    href,
    id,
    disabled = false,
}: {
    /** The export's address, with the list's state as its query. */
    href: string;
    id: string;
    /** Nothing on screen to export. */
    disabled?: boolean;
}) {
    const t = useTranslations('evidenceRequestExport');
    const toast = useToast();
    const [busy, setBusy] = useState(false);

    const run = async () => {
        setBusy(true);
        try {
            const res = await fetch(href);
            if (!res.ok) {
                const reason = exportRefusalReason(await res.json().catch(() => null));
                toast.error(
                    reason === 'EXPORT_TOO_LARGE'
                        ? t('tooLarge')
                        : reason === 'NOTHING_TO_EXPORT'
                          ? t('nothing')
                          : t('failed'),
                );
                return;
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = fileNameOf(res.headers.get('Content-Disposition'), 'evidence-requests.xlsx');
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch {
            toast.error(t('failed'));
        } finally {
            setBusy(false);
        }
    };

    const off = disabled || busy;
    return (
        <OverflowAction
            label={busy ? t('preparing') : t('label')}
            icon={FileSpreadsheet}
            disabled={off}
            onSelect={() => void run()}
            data-testid={`${id}-menu-item`}
        >
            <Button
                variant="secondary"
                size="sm"
                id={id}
                onClick={run}
                disabled={off}
                icon={busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <FileSpreadsheet className="size-4" aria-hidden />}
            >
                {busy ? t('preparing') : t('label')}
            </Button>
        </OverflowAction>
    );
}
