'use client';

/** A VAT treatment of ours in words (Inflect Business P19): the treatment as the VAT page names it, then how much of its tax is credited. */
import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { SAFT_VAT_CODES, VAT_KEY_PARTS, vatKeyParts } from '@/lib/erp/saft/saft-ui';

export function useVatTreatmentWords() {
    const t = useTranslations('modules.erp');
    return useCallback(
        (key: string): string => {
            const { code, part } = vatKeyParts(key);
            const known = SAFT_VAT_CODES.find((c) => c === code);
            if (!known) return key;
            const words = t(`tax.code.${known}`);
            const suffix = VAT_KEY_PARTS.find((p) => p === part);
            return suffix ? t('saft.vatPart', { treatment: words, part: t(`saft.vatPartOf.${suffix}`) }) : words;
        },
        [t],
    );
}
