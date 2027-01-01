'use client';

import { useCallback, useRef } from 'react';
import { newErpCommandId } from '@/lib/erp/ledger-ui';

/**
 * The id a create is sent under (Inflect Business P27.2): kept while the same
 * input is sent again, so a lost answer is replayed, and renewed when the
 * input changes, so a corrected form is a request of its own.
 */
export function useCommandId(input: unknown, prefix: string): () => string {
    const content = JSON.stringify(input);
    const held = useRef<{ content: string; id: string } | null>(null);
    return useCallback(() => {
        if (held.current?.content !== content) held.current = { content, id: newErpCommandId(prefix) };
        return held.current.id;
    }, [content, prefix]);
}
