'use client';

/** What every declaration screen reads its words and sends its steps with (Inflect Business P24). */
import { useCallback, useMemo } from 'react';
import { useLocale } from 'next-intl';
import type { PersonRef } from '@/app-layer/usecases/erp/hr/declarations/views';
import { declaredAmountText } from '@/lib/erp/declarations/declarations-ui';
import { HR_STALE_REASON } from '../send';
import { useHrSend, useHrT, type HrSender, type HrTranslate } from '../use-hr-ui';

export interface DeclarationWords {
    readonly t: HrTranslate;
    /** The server's decimal text, in euro. */
    readonly amount: (text: string) => string;
    /** Whoever a record is about; the number alone when the name cannot be read. */
    readonly person: (p: PersonRef) => string;
}

export function useDeclarationWords(): DeclarationWords {
    const t = useHrT();
    const locale = useLocale();
    return useMemo(() => ({ t, amount: (text) => declaredAmountText(text, locale), person: (p) => p.name ?? p.employmentNumber }), [t, locale]);
}

/** One sender. A declaration that moved is handled like every other record somebody changed: read again, and confirmed again. */
export function useDeclarationSend(): HrSender {
    const send = useHrSend();
    return useCallback(
        async (path, body, method) => {
            const result = await send(path, body, method);
            return !result.ok && result.reason === 'ERP_DECLARATION_CHANGED' ? { ...result, reason: HR_STALE_REASON } : result;
        },
        [send],
    ) as HrSender;
}
