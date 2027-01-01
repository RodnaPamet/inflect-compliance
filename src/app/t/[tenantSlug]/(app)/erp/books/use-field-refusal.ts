'use client';

/**
 * Which field of a set-up form is wrong (Inflect Business), whether the form
 * saw it first or the server did, and the sentence that says what to enter.
 * The sentence stands at the field; the line beside the buttons points at it.
 */
import { useCallback, useState } from 'react';
import type { DocRefusal } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';

export function useFieldRefusal<F extends string>(prefix: string, fields: readonly F[]) {
    const t = useErpT();
    const [bad, setBad] = useState<F | null>(null);
    const explain = useCallback(
        (refusal: DocRefusal): string | null => {
            const named = refusal.reason === 'ERP_FIELD_INVALID' ? fields.find((f) => f === refusal.details?.field) : undefined;
            setBad(named ?? null);
            return named ? t('erp.setup.checkField') : null;
        },
        [fields, t],
    );
    return {
        bad,
        explain,
        /** Marks the field and gives the line that points at it. */
        point: (field: F): string => {
            setBad(field);
            return t('erp.setup.checkField');
        },
        clear: () => setBad(null),
        errorOf: (field: F): string | undefined => (bad === field ? t(`erp.setup.${prefix}.need.${field}`) : undefined),
    };
}
