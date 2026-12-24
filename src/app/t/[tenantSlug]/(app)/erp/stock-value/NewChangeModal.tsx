'use client';

/** The first step of a change to the value of the stock (Inflect Business P26): which kind it is, each in one sentence. */
import { useState } from 'react';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { NEW_CHANGE_KINDS, type NewChangeKind } from '@/lib/erp/costing/value-ui';
import { useErpT } from '../_shared/use-erp-ui';
import { ValueFormModal } from './ValueFormModal';

export function NewChangeModal({ onClose, onChoose }: { onClose: () => void; onChoose: (kind: NewChangeKind) => void }) {
    const t = useErpT();
    const [kind, setKind] = useState<NewChangeKind | null>(null);
    return (
        <ValueFormModal
            id="erp-new-change"
            title={t('erp.stockValue.newChange.title')}
            description={t('erp.stockValue.newChange.description')}
            confirmLabel={t('erp.stockValue.newChange.next')}
            disabled={kind === null}
            saving={false}
            error={null}
            onClose={onClose}
            onConfirm={() => kind && onChoose(kind)}
        >
            <RadioGroup aria-label={t('erp.stockValue.newChange.title')} className="space-y-tight" value={kind ?? ''} onValueChange={(v) => setKind(NEW_CHANGE_KINDS.find((k) => k === v) ?? null)}>
                {NEW_CHANGE_KINDS.map((k) => (
                    <ShadedRow as="label" key={k} interactive selected={kind === k} className="flex cursor-pointer items-start gap-compact text-sm" htmlFor={`erp-new-change-${k}`}>
                        <RadioGroupItem value={k} id={`erp-new-change-${k}`} size="sm" className="mt-0.5" />
                        <span>
                            <span className="block font-medium text-content-default">{t(`erp.stockValue.kind.${k}`)}</span>
                            <span className="block text-content-muted">{t(`erp.stockValue.kindHint.${k}`)}</span>
                        </span>
                    </ShadedRow>
                ))}
            </RadioGroup>
        </ValueFormModal>
    );
}
