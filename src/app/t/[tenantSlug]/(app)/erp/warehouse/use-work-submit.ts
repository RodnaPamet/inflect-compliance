'use client';

/**
 * Sending one list of work (Inflect Business P25.2c). A list has one command
 * id for its life, so the act is recorded once however often it is sent.
 *
 * When no answer arrives the stock may already have moved. What was sent is
 * then kept exactly as it was and the list is locked: the only ways on are
 * to send the very same thing again, which the server answers with the
 * movement it already has, or to start over. A refusal is an answer: nothing
 * moved, everything typed stays, and the list can be changed and sent again.
 */
import { useRef, useState } from 'react';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { erpSend, type ErpSendResult } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { refusalText, useErpT } from '../_shared/use-erp-ui';

type Refusal = Extract<ErpSendResult<unknown>, { ok: false }>;
const noAnswer = (r: Refusal) => r.status === 0 || r.status >= 500;

export interface WorkSubmit {
    sending: boolean;
    error: string | null;
    setError: (message: string | null) => void;
    /** Something was sent and no answer came: only the same thing may be sent again. */
    unanswered: boolean;
    /** The act itself. Null when it was refused or no answer came. */
    send: <T>(path: string, body: Record<string, unknown>) => Promise<T | null>;
    /** The same act once more, word for word. */
    resend: <T>() => Promise<T | null>;
    /**
     * A step before the act. The same content keeps its command until it is
     * answered, so a lost answer never makes it twice.
     */
    prepare: <T>(path: string, body: Record<string, unknown>) => Promise<T | null>;
}

export function useWorkSubmit(prefix: string, onRefused: () => void): WorkSubmit {
    const t = useErpT();
    const apiUrl = useTenantApiUrl();
    const [commandId] = useState(() => newErpCommandId(prefix));
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [kept, setKept] = useState<{ path: string; body: Record<string, unknown> } | null>(null);
    const prepared = useRef(new Map<string, string>());

    async function post<T>(path: string, body: Record<string, unknown>, hold: boolean): Promise<T | null> {
        setSending(true);
        setError(null);
        const result = await erpSend<T>(apiUrl(path), body, t('erp.stockRefusal.unanswered'));
        setSending(false);
        if (result.ok) return result.body;
        const lost = noAnswer(result);
        if (hold) setKept(lost ? { path, body } : null);
        setError(lost ? t(hold ? 'erp.warehouseWork.unanswered' : 'erp.stockRefusal.unanswered') : refusalText(t, result));
        if (!lost) onRefused();
        return null;
    }

    return {
        sending,
        error,
        setError,
        unanswered: kept !== null,
        send: (path, body) => post(path, { ...body, commandId }, true),
        resend: () => (kept ? post(kept.path, kept.body, true) : Promise.resolve(null)),
        prepare: async <T,>(path: string, body: Record<string, unknown>) => {
            const content = JSON.stringify([path, body]);
            const id = prepared.current.get(content) ?? newErpCommandId(prefix);
            prepared.current.set(content, id);
            const answer = await post<T>(path, { ...body, commandId: id }, false);
            if (answer) prepared.current.delete(content);
            return answer;
        },
    };
}
