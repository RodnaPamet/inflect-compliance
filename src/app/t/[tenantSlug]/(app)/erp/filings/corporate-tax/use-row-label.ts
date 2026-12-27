'use client';

/** What a line of the return is called in the reader's language; the form's own words for a code this build does not know. */
import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { CIT_ROW_OF } from '@/lib/erp/cit/rows';

export function useRowLabel(): (code: string, fallback?: string) => string {
    const t = useTranslations('modules.erp.corporateTax');
    return useCallback(
        (code: string, fallback?: string) => (CIT_ROW_OF.has(code) ? t(`row.${code}` as Parameters<typeof t>[0]) : (fallback ?? code)),
        [t],
    );
}
