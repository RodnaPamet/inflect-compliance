'use client';

/** НОИ's own names for its numbers, in the reader's language: the control sheet says them the same way. */
import { useCallback } from 'react';
import { useLocale } from 'next-intl';
import type { Words } from '@/lib/erp/benefits/noi-words';

export function useNoiWords(): (words: Words) => string {
    const locale = useLocale() === 'bg' ? 'bg' : 'en';
    return useCallback((words: Words) => words[locale], [locale]);
}
