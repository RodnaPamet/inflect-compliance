'use client';

import { useEffect } from 'react';

import { useReportAssistantContext } from '@/components/assistant/assistant-page-context';

/**
 * Tells the in-product assistant which book a bank page is of (#6958). Its
 * tools read one book by id, and these pages open on a book the address names
 * only after somebody has chosen another. The page's other filters come from
 * the address as everywhere. `account` and `transaction` are the ones the page
 * shows, where it has them: an address may still name one of another book.
 */
export function useAssistantBook(book: string | null, account?: string | null, transaction?: string | null): void {
    const report = useReportAssistantContext();
    useEffect(() => {
        if (book === null) return;
        report({ shown: { book, ...(account === undefined ? {} : { account }), ...(transaction === undefined ? {} : { transaction }) } });
        return () => report({});
    }, [report, book, account, transaction]);
}
