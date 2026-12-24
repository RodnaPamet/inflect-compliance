'use client';

/**
 * What every answer of НАП is recorded with (Inflect Business P17): when it
 * came, how it reached the workspace, and the checksum of the saved notice.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { TAX_ACQUISITIONS, taxInstant } from '@/lib/erp/tax-ui';
import { ChoiceField, DayTimeField } from '../../fields';

export interface AnswerDraft {
    day: string;
    time: string;
    acquisition: string;
    noticeSha256: string;
}

const BLANK: AnswerDraft = { day: '', time: '', acquisition: 'PORTAL', noticeSha256: '' };

/** The draft, what is missing from it as a sentence, and its part of the request. */
export function useAnswerDraft() {
    const t = useTranslations('modules');
    const [draft, setDraft] = useState(BLANK);
    const at = taxInstant(draft.day, draft.time);
    const hash = draft.noticeSha256.trim().toLowerCase();
    const missing = !at ? t('erp.tax.need.moment') : hash && !/^[0-9a-f]{64}$/.test(hash) ? t('erp.tax.need.noticeHash') : null;
    return { draft, setDraft, at, missing, body: { acquisition: draft.acquisition, ...(hash ? { noticeSha256: hash } : {}) } };
}

export function AnswerFields({ id, dayLabel, draft, onChange }: { id: string; dayLabel: string; draft: AnswerDraft; onChange: (draft: AnswerDraft) => void }) {
    const t = useTranslations('modules');
    return (
        <>
            <DayTimeField
                id={id}
                dayLabel={dayLabel}
                day={draft.day}
                time={draft.time}
                onDay={(day) => onChange({ ...draft, day })}
                onTime={(time) => onChange({ ...draft, time })}
            />
            <ChoiceField
                id={`${id}-acquisition`}
                label={t('erp.taxPackage.answers.how')}
                options={TAX_ACQUISITIONS.map((a) => ({ value: a, label: t(`erp.taxPackage.acquisition.${a}`) }))}
                value={draft.acquisition}
                onChange={(acquisition) => onChange({ ...draft, acquisition })}
            />
            <FormField label={t('erp.taxPackage.answers.noticeHash')} description={t('erp.taxPackage.answers.noticeHashHint')}>
                <Input
                    id={`${id}-notice`}
                    value={draft.noticeSha256}
                    onChange={(e) => onChange({ ...draft, noticeSha256: e.target.value })}
                    maxLength={64}
                    autoComplete="off"
                />
            </FormField>
        </>
    );
}
