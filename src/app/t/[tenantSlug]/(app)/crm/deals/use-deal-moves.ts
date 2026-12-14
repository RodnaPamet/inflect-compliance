'use client';

/**
 * The one move command, as the deal screens send it (Inflect Business P04.3).
 *
 * A move names the destination, the version of the deal the person read and
 * one command id. The board shows the deal in its new stage at once
 * (`OPTIMISTIC_MOVES`), then lays the server's answer over it: the deal as it
 * moved, or, when somebody else changed it first, the deal as it is now with
 * a notice to move it again if it still needs moving. A move that never got
 * an answer (the network, a server fault) can be sent again: the retry carries
 * the SAME command id, so the server answers it with the first result and the
 * deal never moves twice.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '@/lib/crm/send';
import type { CrmTranslate } from '../_shared/use-crm-ui';
import {
    dealRowOf,
    movedDeal,
    newCommandId,
    type CrmDealLostReasonValue,
    type CrmDealRow,
    type CrmStageRow,
    type DealOverride,
} from './deal-ui';

/**
 * Whether the board moves a card before the server answers. The rollback of
 * P04.3 sets it false: a card then stays where it is until the move is
 * recorded, and the list view, read from the server, is always one click away.
 */
export const OPTIMISTIC_MOVES = true;

export interface MoveExtras {
    lostReason?: CrmDealLostReasonValue | null;
    /** Why: required to reopen a won or lost deal, and to correct a move. */
    note?: string | null;
    /** A compensating move: the deal's latest change, which this undoes. */
    correctsChangeId?: string | null;
}

export interface MoveNotice {
    variant: 'warning' | 'error';
    text: string;
    /** True when the move went unanswered and `retry` may send it again. */
    retryable?: boolean;
}

interface SentMove {
    deal: CrmDealRow;
    to: CrmStageRow;
    extras: MoveExtras;
    commandId: string;
}

function moveBody(m: SentMove): Record<string, unknown> {
    return {
        stageId: m.to.id,
        expectedVersion: m.deal.version,
        commandId: m.commandId,
        ...(m.extras.lostReason ? { lostReason: m.extras.lostReason } : {}),
        ...(m.extras.note?.trim() ? { reason: m.extras.note.trim() } : {}),
        ...(m.extras.correctsChangeId ? { correctsChangeId: m.extras.correctsChangeId } : {}),
    };
}

export interface DealMoves {
    overrides: ReadonlyMap<string, DealOverride>;
    notice: MoveNotice | null;
    /** The last outcome in words, for a polite live region. */
    announcement: string;
    send: (deal: CrmDealRow, to: CrmStageRow, extras?: MoveExtras) => Promise<boolean>;
    /** Send the unanswered move again, under the same command id. */
    retry: () => void;
    dismissNotice: () => void;
    /** Forget overrides the list has caught up with. */
    forget: (ids: readonly string[]) => void;
}

export function useDealMoves({ t, onSettled }: { t: CrmTranslate; onSettled: () => void }): DealMoves {
    const apiUrl = useTenantApiUrl();
    const [overrides, setOverrides] = useState<ReadonlyMap<string, DealOverride>>(() => new Map());
    const [notice, setNotice] = useState<MoveNotice | null>(null);
    const [unansweredMove, setUnansweredMove] = useState<SentMove | null>(null);
    const [announcement, setAnnouncement] = useState('');
    const inFlight = useRef(new Set<string>());

    const put = useCallback((id: string, value: DealOverride | null) => {
        setOverrides((prev) => {
            const next = new Map(prev);
            if (value) next.set(id, value);
            else next.delete(id);
            return next;
        });
    }, []);

    const deliver = useCallback(
        async (m: SentMove): Promise<boolean> => {
            const id = m.deal.id;
            if (inFlight.current.has(id)) return false;
            inFlight.current.add(id);
            setNotice(null);
            setUnansweredMove(null);
            if (OPTIMISTIC_MOVES) put(id, { deal: movedDeal(m.deal, m.to), pending: true });
            const result = await crmSend<{ deal: Parameters<typeof dealRowOf>[0] }>(
                apiUrl(`/crm/deals/${id}/moves`),
                'POST',
                moveBody(m),
                t('crm.deals.move.failed'),
            );
            inFlight.current.delete(id);
            if (result.ok) {
                put(id, { deal: dealRowOf(result.body.deal), pending: false });
                setAnnouncement(t('crm.deals.move.moved', { title: m.deal.title, stage: m.to.name }));
                onSettled();
                return true;
            }
            const latest = result.reason === 'CRM_STALE_VERSION' ? result.details?.latest : undefined;
            if (latest && typeof latest === 'object') {
                // Somebody else changed it first: show it as it is now, never as we hoped.
                put(id, { deal: dealRowOf(latest as Parameters<typeof dealRowOf>[0]), pending: false });
                setNotice({ variant: 'warning', text: t('crm.deals.move.stale', { title: m.deal.title }) });
                setAnnouncement(t('crm.deals.move.stale', { title: m.deal.title }));
                onSettled();
                return false;
            }
            put(id, null);
            const unanswered = result.status === 0 || result.status >= 500;
            setNotice({
                variant: 'error',
                text: unanswered ? t('crm.deals.move.unanswered', { title: m.deal.title }) : result.message,
                ...(unanswered ? { retryable: true } : {}),
            });
            if (unanswered) setUnansweredMove(m);
            setAnnouncement(result.message);
            if (!unanswered) onSettled();
            return false;
        },
        [apiUrl, onSettled, put, t],
    );

    const send = useCallback(
        (deal: CrmDealRow, to: CrmStageRow, extras: MoveExtras = {}) => deliver({ deal, to, extras, commandId: newCommandId() }),
        [deliver],
    );

    const forget = useCallback((ids: readonly string[]) => {
        if (ids.length === 0) return;
        setOverrides((prev) => {
            const next = new Map(prev);
            for (const id of ids) next.delete(id);
            return next;
        });
    }, []);

    const retry = useCallback(() => {
        if (unansweredMove) void deliver(unansweredMove);
    }, [deliver, unansweredMove]);

    const dismissNotice = useCallback(() => {
        setNotice(null);
        setUnansweredMove(null);
    }, []);

    return useMemo(
        () => ({ overrides, notice, announcement, send, retry, dismissNotice, forget }),
        [overrides, notice, announcement, send, retry, dismissNotice, forget],
    );
}
