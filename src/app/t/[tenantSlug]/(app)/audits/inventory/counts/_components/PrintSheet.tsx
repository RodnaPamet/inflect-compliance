'use client';

/** The printed sheet as a PDF (Infleqt Audit 7b): fetched, so a refusal is said in words and not saved as a file. */
import { useState } from 'react';
import { Printer } from 'lucide-react';

import { OverflowAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { fileNameOf } from '@/components/evidence-requests/ExportExcelButton';
import { saveBlob } from '@/lib/save-blob';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { countPath, useCountWords } from './count-ui';

/** A sheet of a thousand lines takes a while to make. */
const PRINT_MS = 60_000;

/** `place`: of one place only. `empty`: without lines, to write on. */
export function PrintSheet({ countId, place, empty = false, id }: { countId: string; place?: string; empty?: boolean; id: string }) {
    const words = useCountWords();
    const { t } = words;
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [busy, setBusy] = useState(false);
    const label = t(empty ? 'print.empty' : place === undefined ? 'print.all' : 'print.place');

    async function print() {
        setBusy(true);
        try {
            const query = new URLSearchParams({ ...(place === undefined ? {} : { place }), ...(empty ? { empty: '1' } : {}) }).toString();
            const res = await fetch(apiUrl(`${countPath(countId)}/print${query ? `?${query}` : ''}`), { signal: AbortSignal.timeout(PRINT_MS) });
            if (!res.ok) {
                const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
                toast.error(words.refusal(body?.error));
                return;
            }
            saveBlob(await res.blob(), fileNameOf(res.headers.get('Content-Disposition'), 'count-sheet.pdf'));
        } catch {
            toast.error(t('print.failed'));
        } finally {
            setBusy(false);
        }
    }
    return (
        <OverflowAction label={label} icon={Printer} disabled={busy} onSelect={() => void print()} data-testid={`${id}-menu`}>
            <Button variant="secondary" size="sm" onClick={() => void print()} loading={busy} disabled={busy} id={id} icon={<Printer className="size-4" aria-hidden="true" />}>
                {label}
            </Button>
        </OverflowAction>
    );
}
