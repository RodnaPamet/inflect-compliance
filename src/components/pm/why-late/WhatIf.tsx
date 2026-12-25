'use client';

/**
 * "What if" (roadmap 7.5a): one item of the chain with another length, start
 * date or due date, and what the engine says then of the item or milestone the
 * page is about, its milestone and the project. The server works it out over
 * changed copies; nothing is stored, and the panel says so before and after.
 */
import { useTranslations } from 'next-intl';
import { useId, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import { WHAT_IF_MAX_DAYS, type WhatIfAnswer, type WhatIfAsked, type WhatIfEffect, type WhatIfField, type WhyLate, type WhyLink } from '@/lib/pm/work-items/why-late';
import { missedLine, type WhyTeller } from '@/lib/pm/work-items/why-late-words';

import { useWhatIf, whatIfPath, type WhyLateAbout } from './use-why-late';

/** What each field starts from: what the timeline has now. */
const startOf = (link: WhyLink) => ({
    days: String(Math.max(1, link.workingDays)),
    startDate: link.plannedStart ?? link.startDate,
    dueDate: link.plannedFinish ?? link.finishDate,
});

function effectLine({ t, date }: WhyTeller, e: WhatIfEffect): string {
    const [was, finish] = [date(e.before.finishDate), date(e.after.finishDate)];
    if (e.before.finishDate === e.after.finishDate) return t('whatIf.same', { finish });
    const moved = t('whatIf.moved', { finish, was });
    if (e.moved === 0) return moved;
    return `${moved}, ${e.moved < 0 ? t('whatIf.earlier', { days: -e.moved }) : t('whatIf.later', { days: e.moved })}`;
}

function Effects({ answer, tell }: { answer: WhatIfAnswer; tell: WhyTeller }) {
    const { t, date } = tell;
    const values = { key: answer.item.key, days: answer.workingDays, date: answer.field === 'days' ? '' : date((answer.field === 'startDate' ? answer.startDate : answer.dueDate)!) };
    return (
        <div className="space-y-tight" data-testid="pm-what-if-result">
            <p className="text-sm text-content-default">{t(`whatIf.result.${answer.field}`, values)}</p>
            <ul aria-label={t('whatIf.result.label')} className="space-y-tight text-sm">
                {answer.effects.map((e) => (
                    <li key={`${e.of}-${e.name}`}>
                        <span className="font-medium text-content-emphasis">{t(`whatIf.of.${e.of}`, { name: e.name })}</span>: {effectLine(tell, e)}
                        {e.after.missed.length > 0 ? (
                            <ul className="list-disc pl-5 text-content-muted">
                                {e.after.missed.map((m) => (
                                    <li key={m.deadline}>{missedLine(tell, m)}</li>
                                ))}
                            </ul>
                        ) : (
                            e.before.missed.length > 0 && <>, {t('whatIf.noLongerLate')}</>
                        )}
                    </li>
                ))}
            </ul>
            <p className="text-xs text-content-muted">{t('whatIf.nothingSaved')}</p>
        </div>
    );
}

export function WhatIf({ about, why, tell }: { about: WhyLateAbout; why: WhyLate; tell: WhyTeller }) {
    const tWhatIf = useTranslations('modules.pm.whyLate.whatIf');
    const headingId = useId();
    const choices = why.chain.filter((l) => l.whatIf.length > 0);
    const [link, setLink] = useState<WhyLink>(choices[0]!);
    const [field, setField] = useState<WhatIfField>('days');
    const [values, setValues] = useState(() => startOf(choices[0]!));
    const [invalid, setInvalid] = useState(false);
    const [asked, setAsked] = useState<WhatIfAsked | null>(null);
    const { answer, failed, again } = useWhatIf(about, asked);

    const options = choices.map((l) => ({ value: l.item.workItemId, label: `${l.item.key} ${l.item.title}` }));
    const chooseItem = (id: string) => {
        const next = choices.find((l) => l.item.workItemId === id)!;
        setLink(next);
        setValues(startOf(next));
        setInvalid(false);
        // A started item has no start date to try.
        if (!next.whatIf.includes(field)) setField(next.whatIf[0]!);
    };
    const submit = (e: FormEvent) => {
        e.preventDefault();
        const days = Number(values.days);
        const wrong = field === 'days' && !(Number.isInteger(days) && days >= 1 && days <= WHAT_IF_MAX_DAYS);
        setInvalid(wrong);
        if (wrong) return;
        const next: WhatIfAsked = { workItemId: link.item.workItemId, [field]: field === 'days' ? days : values[field] };
        // The same change after a failure is the same address, which nothing would ask for by itself.
        if (failed && asked && whatIfPath(about, asked) === whatIfPath(about, next)) again();
        else setAsked(next);
    };
    const setDate = (name: 'startDate' | 'dueDate') => (d: Date | null) => {
        const day = toYMD(d);
        if (day) setValues((v) => ({ ...v, [name]: day }));
    };

    return (
        <section aria-labelledby={headingId} className="space-y-default border-t border-border-subtle pt-4" data-testid="pm-what-if">
            <div className="space-y-1">
                <Heading level={3} id={headingId}>
                    {tWhatIf('title')}
                </Heading>
                <p className="text-xs text-content-muted">{tWhatIf('description')}</p>
            </div>
            <form onSubmit={submit} noValidate className="space-y-default">
                {options.length > 1 && (
                    <FormField label={tWhatIf('item')}>
                        <Combobox id="pm-what-if-item" selected={options.find((o) => o.value === link.item.workItemId) ?? null} setSelected={(o) => o && chooseItem(o.value)} options={options} hideSearch caret />
                    </FormField>
                )}
                <div className="flex flex-col gap-default sm:flex-row sm:flex-wrap sm:items-end">
                    <FormField label={tWhatIf('change')}>
                        <ToggleGroup
                            ariaLabel={tWhatIf('change')}
                            options={link.whatIf.map((f) => ({ value: f, label: tWhatIf(`field.${f}`) }))}
                            selected={field}
                            selectAction={(f) => {
                                setField(f as WhatIfField);
                                setInvalid(false);
                            }}
                        />
                    </FormField>
                    {field === 'days' ? (
                        <FormField label={tWhatIf('daysLabel')} error={invalid ? tWhatIf('daysInvalid', { max: WHAT_IF_MAX_DAYS }) : undefined}>
                            <Input id="pm-what-if-days" type="number" min={1} max={WHAT_IF_MAX_DAYS} value={values.days} onChange={(e) => setValues((v) => ({ ...v, days: e.target.value }))} />
                        </FormField>
                    ) : (
                        <FormField label={tWhatIf(`field.${field}`)}>
                            <DatePicker key={`${link.item.workItemId}-${field}`} id={`pm-what-if-${field}`} value={parseYMD(values[field])} onChange={setDate(field)} />
                        </FormField>
                    )}
                    <Button type="submit" variant="secondary" text={tWhatIf('submit')} />
                </div>
            </form>
            {/* There before the answer, so that what comes into it is read out. */}
            <div role="status">
                {asked && !answer && !failed && <p className="text-sm text-content-muted">{tWhatIf('working')}</p>}
                {failed && <p className="text-sm text-content-error">{tWhatIf('failed')}</p>}
                {answer && <Effects answer={answer} tell={tell} />}
            </div>
        </section>
    );
}
