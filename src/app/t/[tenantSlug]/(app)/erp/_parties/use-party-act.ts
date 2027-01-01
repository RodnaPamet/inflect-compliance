'use client';

/** One act on a customer or supplier already on record, each refusal in this area's own words. */
import { useCallback } from 'react';
import { PARTY_REFUSALS, partyRefusalKey, type PartyRole } from '@/lib/erp/parties-ui';
import { useDocAct, type DocRefusal } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';

export function usePartyAct(role: PartyRole, onStale?: () => void) {
    const t = useErpT();
    const explain = useCallback(
        (refusal: DocRefusal) => {
            const key = partyRefusalKey(role, refusal);
            return key ? t(key) : null;
        },
        [role, t],
    );
    return useDocAct('party', PARTY_REFUSALS, { onStale, explain });
}
