'use client';

/**
 * What happens after a form of the SAF-T page ends (Inflect Business P19):
 * done says so and reads the list again, an old version reads it again and
 * asks the person to look before acting.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useToast } from '@/components/ui/hooks';

export function useSaftDialog<T>(refresh: () => void) {
    const t = useTranslations('modules.erp.saft');
    const toast = useToast();
    const [dialog, setDialog] = useState<T | null>(null);
    const close = useCallback(() => setDialog(null), []);
    const done = useCallback(
        (message: string) => {
            setDialog(null);
            toast.success(message);
            refresh();
        },
        [toast, refresh],
    );
    const stale = useCallback(() => {
        setDialog(null);
        toast.error(t('stale'));
        refresh();
    }, [toast, t, refresh]);
    return { dialog, open: setDialog, close, done, stale };
}
