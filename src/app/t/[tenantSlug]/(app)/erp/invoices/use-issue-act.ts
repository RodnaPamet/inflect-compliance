'use client';

/**
 * Issuing in two steps: the form is checked, then what is about to be issued
 * is read once more and sent. A refusal goes back to the form with its reason
 * in words, and the same command is sent again after it is put right.
 */
import { useCallback, useState } from 'react';
import { invoiceRefusalKey } from '@/lib/erp/invoices-ui';
import { useDocAct, type DocRefusal } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';

const NO_REFUSALS: Readonly<Record<string, string>> = {};

export function useIssueAct<B>(prefix: string) {
    const t = useErpT();
    /** What the review shows and sends; null while the form is filled in. */
    const [ready, setReady] = useState<B | null>(null);
    const [reason, setReason] = useState<string | null>(null);
    const explain = useCallback(
        (refusal: DocRefusal): string | null => {
            setReason(refusal.reason ?? null);
            setReady(null);
            const key = invoiceRefusalKey(refusal.reason, refusal.details);
            return key ? t(key) : null;
        },
        [t],
    );
    const act = useDocAct(prefix, NO_REFUSALS, { explain });
    const back = () => setReady(null);
    const review = (body: B) => {
        act.setError(null);
        setReason(null);
        setReady(body);
    };
    return { act, ready, reason, review, back };
}
