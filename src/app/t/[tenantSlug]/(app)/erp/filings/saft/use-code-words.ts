'use client';

/** How the codes of one kind are written (Inflect Business P19): ours by its label, НАП's by its code and its name. */
import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import type { SaftMappingKind, SaftMappingRow } from '@/lib/erp/saft/contract';
import { SAFT_ASSET_CATEGORIES, SAFT_SERVICE_CODE } from '@/lib/erp/saft/saft-ui';
import { useVatTreatmentWords } from './use-vat-words';

export function useCodeWords(kind: SaftMappingKind) {
    const t = useTranslations('modules.erp');
    const vatWords = useVatTreatmentWords();
    const ownWords = useCallback(
        (row: Pick<SaftMappingRow, 'sourceKey' | 'label'>): string => (kind === 'VAT_TREATMENT' ? vatWords(row.sourceKey) : row.label === row.sourceKey ? '' : row.label),
        [kind, vatWords],
    );
    const targetWords = useCallback(
        (code: string, name: string | null): string => {
            if (kind === 'ASSET_CATEGORY') {
                const category = Object.hasOwn(SAFT_ASSET_CATEGORIES, code) ? SAFT_ASSET_CATEGORIES[code as keyof typeof SAFT_ASSET_CATEGORIES] : undefined;
                if (category) return t(`assetRegister.taxCategory.${category}`);
                return category === null ? t('saft.codes.noCategory') : code;
            }
            if (kind === 'ITEM_COMMODITY') return code === SAFT_SERVICE_CODE ? t('saft.codes.serviceCode', { code }) : code;
            return name ? `${code} · ${name}` : code;
        },
        [kind, t],
    );
    return { ownWords, targetWords };
}
