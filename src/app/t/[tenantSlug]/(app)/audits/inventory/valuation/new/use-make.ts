'use client';

/**
 * Making a valuation (Infleqt Audit 7c). A very long list takes up to three minutes, and
 * sometimes it has to wait for an import or for another calculation: the page then asks
 * again by itself, for four minutes. It always sends the same key until an answer in the
 * form changes, so a run whose answer was lost is found and not made twice.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { RunView } from '@/app-layer/usecases/audit-inventory-runs';
import { apiPost } from '@/lib/api-client';
import { CALCULATION_TRANSACTION_MS } from '@/lib/audit-inventory/runs';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { refusedBecause } from '../../../datasets/_components/dataset-ui';
import { RUNS_PATH } from '../_components/valuation-ui';

/** The server ends the whole of it before this. */
const ANSWER_MS = CALCULATION_TRANSACTION_MS + 10_000;
const AGAIN_MS = 5_000;
const PATIENCE_MS = 240_000;
/** Said by what stands before the application, which knows nothing of the calculation. */
const NO_ANSWER: ReadonlySet<number | undefined> = new Set([undefined, 502, 503, 504]);

export type Waiting = 'ANOTHER_CALCULATION' | 'CLIENT_DATA' | 'LOST';
export type Outcome<View = RunView> = { run: View } | { stopped: 'BY_PERSON' | 'GAVE_UP' } | { refused: unknown };

/** What it waits for, and null when waiting would change nothing. */
function waitsFor(err: unknown): Waiting | null {
    const because = refusedBecause(err) as { reason: string; waitsFor?: unknown } | null;
    if (because?.reason === 'CALCULATION_WAITS') return because.waitsFor === 'ANOTHER_CALCULATION' || because.waitsFor === 'CLIENT_DATA' ? because.waitsFor : null;
    return because === null && NO_ANSWER.has((err as { status?: number } | null)?.status) ? 'LOST' : null;
}

/** Of a valuation unless said: an ageing is made at the same address. */
export function useMake<View = RunView>() {
    const apiUrl = useTenantApiUrl();
    const [busy, setBusy] = useState(false);
    const [waiting, setWaiting] = useState<Waiting | null>(null);
    const sent = useRef<{ body: string; key: string } | null>(null);
    const stop = useRef<AbortController | null>(null);
    useEffect(() => () => stop.current?.abort(), []);

    const make = useCallback(
        async (body: object): Promise<Outcome<View>> => {
            const said = JSON.stringify(body);
            if (sent.current?.body !== said) sent.current = { body: said, key: crypto.randomUUID() };
            const { key } = sent.current;
            const { signal } = (stop.current = new AbortController());
            const until = Date.now() + PATIENCE_MS;
            setBusy(true);
            try {
                for (;;) {
                    try {
                        return { run: await apiPost<View>(apiUrl(RUNS_PATH), { ...body, commandKey: key }, undefined, { signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS)]) }) };
                    } catch (err) {
                        const what = waitsFor(err);
                        if (signal.aborted) return { stopped: 'BY_PERSON' };
                        if (what === null) return { refused: err };
                        if (Date.now() + AGAIN_MS > until) return { stopped: 'GAVE_UP' };
                        setWaiting(what);
                    }
                    await new Promise<void>((done) => {
                        const at = setTimeout(done, AGAIN_MS);
                        signal.addEventListener('abort', () => (clearTimeout(at), done()), { once: true });
                    });
                    if (signal.aborted) return { stopped: 'BY_PERSON' };
                }
            } finally {
                setBusy(false);
                setWaiting(null);
            }
        },
        [apiUrl],
    );
    return { make, busy, waiting, stop: useCallback(() => stop.current?.abort(), []) };
}
