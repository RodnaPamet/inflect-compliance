'use client';

/**
 * The suggestions for the codes on screen (Inflect Business P19), each with
 * why it is suggested. A person looks, takes away what is wrong, and applies
 * the rest in one act: all of them are set or none is.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Checkbox } from '@/components/ui/checkbox';
import { ShadedRow } from '@/components/ui/shaded-row';
import { SAFT_MAPPING_CHANGES_MAX, type SaftMappingKind, type SaftMappingRow } from '@/lib/erp/saft/contract';
import { SAFT_SEND, suggestedChanges } from '@/lib/erp/saft/saft-ui';
import { SaftFormModal } from './SaftFormModal';
import { useCodeWords } from './use-code-words';
import { useSaftSend } from './use-saft-send';

const ID = 'erp-saft-suggestions';

export function ApplySuggestionsModal({
    bookId,
    kind,
    rows,
    onClose,
    onDone,
    onStale,
}: {
    bookId: string;
    kind: SaftMappingKind;
    rows: readonly SaftMappingRow[];
    onClose: () => void;
    onDone: (message: string) => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules.erp.saft');
    const { ownWords, targetWords } = useCodeWords(kind);
    const offered = rows.slice(0, SAFT_MAPPING_CHANGES_MAX);
    const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
    const chosen = offered.filter((r) => !left.has(r.sourceKey));
    const { saving, error, send } = useSaftSend(onStale);
    const save = async () => {
        const saved = await send<{ changed: number }>(SAFT_SEND.mappings, { bookId, mappingKind: kind, changes: suggestedChanges(chosen) });
        if (saved) onDone(t('codes.applied', { count: saved.changed }));
    };
    return (
        <SaftFormModal
            id={ID}
            title={t('codes.applyTitle')}
            description={t('codes.applyDesc')}
            confirmLabel={t('codes.applyChosen', { count: chosen.length })}
            disabled={chosen.length === 0}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        >
            <ul className="space-y-tight text-sm">
                {offered.map((r) => {
                    const box = `${ID}-${r.sourceKey.replace(/[^A-Za-z0-9_-]/g, '_')}`;
                    return (
                        r.suggestion && (
                            <ShadedRow as="li" key={r.sourceKey} padding="sm">
                                <label className="flex items-start gap-compact" htmlFor={box}>
                                    <Checkbox
                                        id={box}
                                        checked={!left.has(r.sourceKey)}
                                        disabled={saving}
                                        onCheckedChange={(v) =>
                                            setLeft((held) => {
                                                const next = new Set(held);
                                                if (v === true) next.delete(r.sourceKey);
                                                else next.add(r.sourceKey);
                                                return next;
                                            })
                                        }
                                    />
                                    <span className="min-w-0 break-words">
                                        <span className="block font-medium text-content-emphasis">
                                            {kind !== 'VAT_TREATMENT' && <span className="font-mono">{r.sourceKey} </span>}
                                            {ownWords(r)}
                                        </span>
                                        <span className="block text-content-default">{targetWords(r.suggestion.targetCode, r.suggestion.targetName)}</span>
                                        <span className="block text-content-muted">{t(`reason.${r.suggestion.reason}`)}</span>
                                    </span>
                                </label>
                            </ShadedRow>
                        )
                    );
                })}
            </ul>
        </SaftFormModal>
    );
}
