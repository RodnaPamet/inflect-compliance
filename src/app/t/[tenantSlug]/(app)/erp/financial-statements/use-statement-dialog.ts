'use client';

/**
 * What happens after a dialog of the financial-statement page ends (Inflect
 * Business P18.3): done says so and reads the year again, an old version
 * reads it again and asks the person to look before acting.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useToast } from '@/components/ui/hooks';

export function useStatementDialog<T>(refresh: () => void) {
    const t = useTranslations('modules.erp.financialStatements');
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
