'use client';

/**
 * Valuing the stock of a book (Inflect Business P26): the server works for a
 * short while and answers what it did, and is asked again until nothing is
 * left. It stops at a refusal, at a draft journal that holds the postings
 * after it, and at an answer that did nothing; leaving the book stops it too.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { costingBase, runStanding, type CostingRunWire } from '@/lib/erp/costing/value-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useValueRefusal } from './use-value-send';

export interface CostingRunState {
    phase: 'running' | 'done' | 'journal' | 'stuck' | 'refused';
    movements: number;
    batches: number;
    waiting: number;
    journalId: string | null;
    refusal: string | null;
}
const START: CostingRunState = { phase: 'running', movements: 0, batches: 0, waiting: 0, journalId: null, refusal: null };

export function useCostingRun(bookId: string | null, onChanged: () => void) {
    const apiUrl = useTenantApiUrl();
    const refusal = useValueRefusal();
    const [held, setHeld] = useState<{ bookId: string; state: CostingRunState } | null>(null);
    const current = useRef(0);
    useEffect(() => () => void (current.current += 1), [bookId]);

    const start = useCallback(async () => {
        if (!bookId) return;
        const mine = ++current.current;
        let state = START;
        const show = (next: CostingRunState) => {
            state = next;
            if (current.current === mine) setHeld({ bookId, state });
        };
        show(START);
        while (state.phase === 'running' && current.current === mine) {
            const answer = await erpSend<CostingRunWire>(apiUrl(`${costingBase(bookId)}/run`), {}, '');
            if (!answer.ok) {
                show({ ...state, phase: 'refused', refusal: refusal(answer.status === 0 ? 'NO_ANSWER' : answer.reason, answer.details) });
                break;
            }
            const run = answer.body;
            const standing = runStanding(run);
            show({
                phase: standing === 'again' ? 'running' : standing,
                movements: state.movements + run.movementLines + run.cleared, batches: state.batches + run.batchesPosted,
                waiting: run.waiting, journalId: run.waitingJournalId, refusal: null,
            });
        }
        if (current.current === mine) onChanged();
    }, [apiUrl, bookId, onChanged, refusal]);

    const state = held && held.bookId === bookId ? held.state : null;
    return { state, running: state?.phase === 'running', start };
}
export type CostingRunControl = ReturnType<typeof useCostingRun>;
