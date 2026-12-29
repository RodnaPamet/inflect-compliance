'use client';

/** One thing done to the results of a count (Infleqt Audit 7b-2): sent once however often it is pressed, and answered with the results as they are then. */
import { useCallback, useRef, useState } from 'react';

import type { CountResultsView } from '@/app-layer/usecases/audit-inventory-count-results';
import { apiPost } from '@/lib/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { refusedBecause } from '../../../../datasets/_components/dataset-ui';
import { ANSWER_MS, countPath, useCountWords } from '../../_components/count-ui';

/** What the page shows is no longer so. It is read again, and the person decides on what it says then. */
const STALE: ReadonlySet<string> = new Set(['DIFFERENCE_CHANGED', 'DECISION_CHANGED', 'NO_DIFFERENCE', 'COUNT_LINE_NOT_COUNTED', 'RESULTS_CHANGED', 'NOT_CONCLUDED', 'CONCLUSION_CHANGED', 'CONCLUSION_OUT_OF_DATE', 'ALREADY_REVIEWED', 'COUNT_SET_ASIDE', 'AUDIT_CLOSED']);

export interface ResultsAt {
    results: CountResultsView;
    /** The results as an act left them. */
    onResults: (next: CountResultsView) => void;
    readAgain: () => void;
}

export function useAct({ results, onResults, readAgain }: ResultsAt) {
    const words = useCountWords();
    const apiUrl = useTenantApiUrl();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const sent = useRef<{ body: string; key: string } | null>(null);
    const countId = results.count.id;

    /** Whether it was done. */
    const act = useCallback(
        async (what: 'decisions' | 'conclusion' | 'review', body: object): Promise<boolean> => {
            // An answer that was lost on the way is asked for again with the same key.
            const said = JSON.stringify([what, body]);
            if (sent.current?.body !== said) sent.current = { body: said, key: crypto.randomUUID() };
            setBusy(true);
            setError(null);
            try {
                onResults(await apiPost<CountResultsView>(apiUrl(`${countPath(countId)}/${what}`), { ...body, commandKey: sent.current.key }, undefined, { signal: AbortSignal.timeout(ANSWER_MS) }));
                sent.current = null;
                return true;
            } catch (err) {
                setError(words.refusal(err));
                const reason = refusedBecause(err)?.reason;
                if (reason && STALE.has(reason)) readAgain();
                return false;
            } finally {
                setBusy(false);
            }
        },
        [apiUrl, countId, onResults, readAgain, words],
    );
    return { act, busy, error, clear: () => setError(null) };
}
