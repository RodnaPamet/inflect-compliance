'use client';

/**
 * "CSV import" and "Import again" (Islestone module A39b): the button over a
 * hidden file input, which sends the chosen file and opens the import it made.
 */
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRef, useState, type ReactNode } from 'react';

import { refusalText } from '@/components/pm/settings/settings-data';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { useCsvUpload } from './use-imports';

export function ChooseCsvButton({ id, label, variant, icon, previousImportId, disabled = false }: { id: string; label: string; variant: 'primary' | 'secondary'; icon?: ReactNode; previousImportId?: string; disabled?: boolean }) {
    const t = useTranslations('modules.pm.import');
    const toast = useToast();
    const router = useRouter();
    const tenantHref = useTenantHref();
    const upload = useCsvUpload();
    const input = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);

    const send = async (file: File | undefined) => {
        if (!file) return;
        setBusy(true);
        try {
            const created = await upload(file, previousImportId);
            router.push(tenantHref(`/admin/pm/import/${created.id}`));
        } catch (err) {
            toast.error(refusalText(err, t('uploadFailed')));
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            {/* The button is the control; the input only opens the dialog. */}
            <input
                ref={input}
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                data-testid="pm-import-file-input"
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    void send(file);
                }}
            />
            <Button id={id} variant={variant} icon={icon} text={label} disabled={disabled || busy} loading={busy} onClick={() => input.current?.click()} />
        </>
    );
}
