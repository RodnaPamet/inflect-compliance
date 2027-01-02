'use client';

/**
 * Which dialog of the corporate tax page is open, and what happens when it
 * ends (Inflect Business P19): done says so and reads the year again, an old
 * version reads it again and asks the person to look before acting.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useToast } from '@/components/ui/hooks';
import type { CitEntryKind } from '@/lib/erp/cit/contract';

/** The parts the year's facts are stated in; each dialog changes one and keeps the rest. */
export const CIT_FACT_PARTS = ['year', 'donations', 'interest', 'nextYear'] as const;
export type CitFactPart = (typeof CIT_FACT_PARTS)[number];

export type CitDialog = { kind: 'facts'; part: CitFactPart } | { kind: 'entry'; entryKind: CitEntryKind } | { kind: 'company' };

export function useCitDialog(refresh: () => void) {
    const t = useTranslations('modules.erp.corporateTax');
    const toast = useToast();
    const [dialog, setDialog] = useState<CitDialog | null>(null);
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
