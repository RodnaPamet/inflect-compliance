'use client';

/**
 * The facts behind the annual corporate tax return (Inflect Business P19):
 * whether the company was active in a year, and if not, whether tax is still
 * owed for it. A year without activity frees only itself.
 */
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { CitActivity, CitDraft } from '@/lib/erp/filing/scope-form';
import { ChoiceField } from '../tax/fields';

const ANSWERS: readonly CitActivity[] = ['ACTIVE', 'NONE_TAX_DUE', 'NONE'];

export function CitFactsFields({ id, draft, onChange }: { id: string; draft: CitDraft; onChange: (draft: CitDraft) => void }) {
    const t = useTranslations('modules');
    const last = draft.years[draft.years.length - 1];
    return (
        <>
            {draft.years.map((y) => (
                <ChoiceField
                    key={y.year}
                    id={`${id}-activity-${y.year}`}
                    label={t('erp.filings.facts.activityIn', { year: String(y.year) })}
                    options={ANSWERS.map((a) => ({ value: a, label: t(`erp.filings.facts.activity.${a}`) }))}
                    value={y.activity}
                    onChange={(activity) => onChange({ years: draft.years.map((o) => (o.year === y.year ? { ...o, activity: activity as CitActivity } : o)) })}
                />
            ))}
            {draft.years.length < 6 && (
                <Button variant="ghost" size="sm" icon={<Plus />} onClick={() => onChange({ years: [...draft.years, { year: last.year + 1, activity: '' }] })} id={`${id}-add-year`}>
                    {t('erp.filings.facts.addYear', { year: String(last.year + 1) })}
                </Button>
            )}
        </>
    );
}
