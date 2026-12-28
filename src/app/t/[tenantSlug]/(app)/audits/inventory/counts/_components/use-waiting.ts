'use client';

/**
 * The numbers of this count that wait on this device, and their sending (Infleqt
 * Audit 7b, `lib/audit-inventory/waiting-numbers.ts`). They go out when a page of the
 * count opens, when the signal comes back, when the page is looked at again, and
 * every half a minute while there are any.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import type { EntryAnswer, SheetLine } from '@/app-layer/usecases/audit-inventory-counting';
import { apiPost } from '@/lib/api-client';
import { areOnlyInPage, keepWaiting, resultOfFailure, sendWaiting, waitingIn, wordsOf, type SendOutcome, type SendResult, type WaitingNumber, type WaitingScope, type WaitingWords } from '@/lib/audit-inventory/waiting-numbers';
import { onUnsentChange } from '@/lib/hooks/unsent-work';
import { useUnsavedChangesWarning } from '@/lib/hooks/use-unsaved-changes-warning';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';

import { refusedBecause } from '../../../datasets/_components/dataset-ui';
import { countPath } from './count-ui';

const AGAIN_MS = 30_000;
/** A store room with one bar of signal leaves a request hanging for minutes. It is asked again with the same key. */
const ANSWER_MS = 20_000;

export interface Kept {
    number: WaitingNumber;
    /** Null: a note or a spot was typed with it and the page that held them is gone. */
    words: WaitingWords | null;
}
interface Snapshot {
    kept: Kept[];
    onlyInPage: boolean;
}
const NOTHING = JSON.stringify({ kept: [], onlyInPage: false } satisfies Snapshot);

/** `onLine`: a line as the server has it now, or null when it is to be asked. */
export function useWaiting(countId: string, onLine: (line: SheetLine | null) => void) {
    const { tenantId, userId } = useTenantContext();
    const apiUrl = useTenantApiUrl();
    const scope = useMemo<WaitingScope>(() => ({ tenantId, userId, countId }), [tenantId, userId, countId]);
    const text = useSyncExternalStore(
        onUnsentChange,
        useCallback(() => JSON.stringify({ kept: waitingIn(scope).map((number) => ({ number, words: wordsOf(scope, number) })), onlyInPage: areOnlyInPage(scope) } satisfies Snapshot), [scope]),
        () => NOTHING,
    );
    const { kept, onlyInPage } = useMemo(() => JSON.parse(text) as Snapshot, [text]);
    const [outcome, setOutcome] = useState<SendOutcome>('DONE');
    const [sending, setSending] = useState(false);
    const tell = useRef(onLine);
    useEffect(() => {
        tell.current = onLine;
    });

    const sendOne = useCallback(
        async (number: WaitingNumber, said: WaitingWords): Promise<SendResult> => {
            const { hadWords, typedAt, refused, ...entry } = number;
            try {
                const { line } = await apiPost<EntryAnswer>(apiUrl(`${countPath(countId)}/entries`), { ...entry, ...said, typedByUserId: userId }, undefined, { signal: AbortSignal.timeout(ANSWER_MS) });
                tell.current(line);
                return { saved: { round: line.round, parts: line.parts } };
            } catch (err) {
                // It was saved before the page that held its words went, and they are written otherwise now. The first ones stand.
                if (hadWords && refusedBecause(err)?.reason === 'COMMAND_KEY_REUSED') {
                    tell.current(null);
                    return { saved: { round: number.round, parts: number.knownParts + 1 } };
                }
                const result = resultOfFailure(err);
                if ('refused' in result) tell.current(null);
                return result;
            }
        },
        [apiUrl, countId, userId],
    );
    const send = useCallback(async () => {
        setSending(true);
        try {
            setOutcome(await sendWaiting(scope, sendOne));
        } finally {
            setSending(false);
        }
    }, [scope, sendOne]);

    const mayGo = kept.some(({ number, words }) => number.refused === null && words !== null);
    useEffect(() => {
        if (!mayGo) return;
        const again = () => {
            if (document.visibilityState === 'visible') void send();
        };
        again();
        const timer = setInterval(again, AGAIN_MS);
        window.addEventListener('online', again);
        document.addEventListener('visibilitychange', again);
        return () => {
            clearInterval(timer);
            window.removeEventListener('online', again);
            document.removeEventListener('visibilitychange', again);
        };
    }, [mayGo, send]);
    useUnsavedChangesWarning(onlyInPage);

    /** Keep it on the device, and send it. */
    const keep = useCallback(
        (number: WaitingNumber, words?: WaitingWords) => {
            keepWaiting(scope, number, words);
            void send();
        },
        [scope, send],
    );
    return useMemo(() => ({ scope, kept, onlyInPage, outcome, sending, send, keep }), [scope, kept, onlyInPage, outcome, sending, send, keep]);
}
export type Waiting = ReturnType<typeof useWaiting>;
