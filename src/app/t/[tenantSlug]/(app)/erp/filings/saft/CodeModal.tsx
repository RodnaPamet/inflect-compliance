'use client';

/**
 * Which of НАП's codes stands for one of ours (Inflect Business P19). A code
 * nobody has set starts from its suggestion, said to be one. Clearing the
 * choice and saving takes a match away again.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { SAFT_VALUATION_CLASSES, type SaftMappingDetail, type SaftMappingKind, type SaftMappingRow } from '@/lib/erp/saft/contract';
import { SAFT_ACCOUNT_TYPES_UI, SAFT_SEND, SAFT_VALUATION_WORDS } from '@/lib/erp/saft/saft-ui';
import { CodeChoice } from './CodeChoice';
import { ChoiceField } from './fields';
import { SaftFormModal } from './SaftFormModal';
import { useCodeWords } from './use-code-words';
import { useSaftSend } from './use-saft-send';

const ID = 'erp-saft-code-form';
/** The account's own nature says what it is. */
const USUAL = 'USUAL';

export function CodeModal({
    bookId,
    kind,
    row,
    onClose,
    onDone,
    onStale,
}: {
    bookId: string;
    kind: SaftMappingKind;
    row: SaftMappingRow;
    onClose: () => void;
    onDone: (message: string) => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules.erp.saft');
    const { ownWords } = useCodeWords(kind);
    const start = row.targetCode !== null ? row : row.suggestion;
    const [target, setTarget] = useState(start?.targetCode ?? '');
    const [detail, setDetail] = useState<SaftMappingDetail>(start?.detail ?? {});
    const { saving, error, setError, send } = useSaftSend(onStale);
    const own = [kind === 'VAT_TREATMENT' ? '' : row.sourceKey, ownWords(row)].filter(Boolean).join(' ');

    const save = async () => {
        const code = target.trim();
        if (code === '' && row.targetCode === null) {
            setError(t('codes.choose'));
            return;
        }
        if (code !== '' && kind === 'ITEM_COMMODITY' && !/^\d{8}$/.test(code)) {
            setError(t('codes.eightDigits'));
            return;
        }
        if (code !== '' && kind === 'ASSET_CATEGORY' && !detail.valuationClass) {
            setError(t('codes.chooseClass'));
            return;
        }
        const kept = kind === 'ACCOUNT' && detail.accountType ? { accountType: detail.accountType } : kind === 'ASSET_CATEGORY' ? { valuationClass: detail.valuationClass } : null;
        const saved = await send(SAFT_SEND.mappings, {
            bookId,
            mappingKind: kind,
            changes: [{ sourceKey: row.sourceKey, targetCode: code || null, detail: code ? kept : null, expectedRevision: row.revision }],
        });
        if (saved) onDone(t(code ? 'codes.saved' : 'codes.cleared', { own }));
    };
    return (
        <SaftFormModal
            id={ID}
            title={own}
            description={t(`codes.formDesc.${kind}`)}
            confirmLabel={t('codes.save')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        >
            {row.targetCode === null && row.suggestion && (
                <InlineNotice variant="info">
                    {t('codes.startsSuggested')} {t(`reason.${row.suggestion.reason}`)}
                </InlineNotice>
            )}
            <CodeChoice id={ID} kind={kind} value={target} name={start?.targetName ?? null} onChange={setTarget} />
            {kind === 'ACCOUNT' && (
                <ChoiceField
                    id={`${ID}-type`}
                    label={t('codes.accountType')}
                    description={t('codes.accountTypeHint')}
                    options={[{ value: USUAL, label: t('codes.accountTypeOf.usual') }, ...SAFT_ACCOUNT_TYPES_UI.map((value) => ({ value, label: t(`codes.accountTypeOf.${value}`) }))]}
                    value={detail.accountType ?? USUAL}
                    onChange={(value) => setDetail({ accountType: SAFT_ACCOUNT_TYPES_UI.find((a) => a === value) })}
                    optional
                />
            )}
            {kind === 'ASSET_CATEGORY' && (
                <ChoiceField
                    id={`${ID}-class`}
                    label={t('codes.valuationClass')}
                    options={SAFT_VALUATION_CLASSES.map((value) => ({ value, label: t(`codes.valuationClassOf.${SAFT_VALUATION_WORDS[value]}`) }))}
                    value={detail.valuationClass ?? ''}
                    onChange={(value) => setDetail({ valuationClass: SAFT_VALUATION_CLASSES.find((c) => c === value) })}
                />
            )}
            {row.targetCode !== null && target !== '' && (
                <div>
                    <Button variant="ghost" size="sm" onClick={() => setTarget('')} disabled={saving} id={`${ID}-clear`}>
                        {t('codes.clear')}
                    </Button>
                </div>
            )}
            {row.targetCode !== null && target === '' && <InlineNotice variant="warning">{t('codes.willClear')}</InlineNotice>}
        </SaftFormModal>
    );
}
