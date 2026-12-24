'use client';

/** What every stated change carries (Inflect Business P26): its day, its cause and the paper that proves it. */
import { useState } from 'react';
import { isEvidenceRef } from '@/lib/erp/costing/value-ui';
import { ChoiceField, DayField, TextField } from '../assets/fields';
import { useErpT } from '../_shared/use-erp-ui';

export interface ChangeEvidence {
    day: string;
    causeCode: string;
    evidenceReference: string;
}

/** The fields' state; `ready` is null until each of them can be sent. */
export function useChangeEvidence(today: string, causes: readonly string[]) {
    const [evidence, setEvidence] = useState<ChangeEvidence>({ day: today, causeCode: causes.length === 1 ? causes[0] : '', evidenceReference: '' });
    const full = evidence.day !== '' && evidence.day <= today && causes.includes(evidence.causeCode) && isEvidenceRef(evidence.evidenceReference);
    return { evidence, setEvidence, ready: full ? { ...evidence, evidenceReference: evidence.evidenceReference.trim() } : null };
}

export function EvidenceFields({ id, causes, today, value, onChange }: { id: string; causes: readonly string[]; today: string; value: ChangeEvidence; onChange: (next: ChangeEvidence) => void }) {
    const t = useErpT();
    return (
        <div className="grid gap-default md:grid-cols-2">
            {causes.length > 1 && (
                <ChoiceField
                    id={`${id}-cause`}
                    label={t('erp.stockValue.form.cause')}
                    value={value.causeCode}
                    onChange={(causeCode) => onChange({ ...value, causeCode })}
                    options={causes.map((c) => ({ value: c, label: t(`erp.stockValue.cause.${c}`) }))}
                />
            )}
            <DayField
                id={`${id}-day`}
                label={t('erp.stockValue.form.day')}
                description={value.day > today ? t('erp.stockValue.form.dayAhead') : undefined}
                value={value.day}
                onChange={(day) => onChange({ ...value, day })}
                before="2026-01-01"
            />
            <TextField
                id={`${id}-evidence`}
                label={t('erp.stockValue.form.evidence')}
                description={t('erp.stockValue.form.evidenceHint')}
                value={value.evidenceReference}
                onChange={(evidenceReference) => onChange({ ...value, evidenceReference })}
            />
        </div>
    );
}
