'use client';

/**
 * What only a person knows about somebody's year (Inflect Business P32.3): the
 * employee's own statements, the papers that came in time and another
 * employer's certificate. It shows what payroll holds, asks only what that
 * leaves open, and guesses nothing. Sending it prepares; a second person decides.
 */
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Heading } from '@/components/ui/typography';
import type { YearOverview, YearPersonView } from '@/app-layer/usecases/erp/hr/year-end/views';
import { DONATION_CODES, MONTHLY_RELIEFS, UNTAXED_SORTS } from '@/lib/erp/hr/year-end/contract';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ChoiceField } from '../../../tax/fields';
import { DayField } from '../../DayField';
import { HrDialog } from '../../HrDialog';
import { useCommandId, useHrSend } from '../../use-hr-ui';
import { Acknowledge } from '../[runId]/Acknowledge';
import { usePayrollWords } from '../use-payroll';
import { COUNTED_RELIEFS, DRAFT_RELIEFS, draftOf, emptyOther, factsOf, OTHER_AMOUNTS, PAID_RELIEFS, type DraftRelief, type OtherDraft, type ReliefDraft, type YearDraft } from './year-draft';
import { blockersIn, YEAR_PATH } from './year-ui';
import { PayrollFigures } from './YearPerson';

const OTHERS_MAX = 20;
const isOneOf = (list: readonly string[], relief: DraftRelief) => list.includes(relief);

export function SettleYearModal({ person, year, onClose, onReread, onDone }: { person: YearPersonView; year: YearOverview; onClose: () => void; onReread: () => void; onDone: () => void }) {
    const { t } = usePayrollWords();
    const send = useHrSend();
    const commandIdFor = useCommandId();
    const [draft, setDraft] = useState<YearDraft>(() => draftOf(person));
    const set = (part: Partial<YearDraft>) => setDraft((now) => ({ ...now, ...part }));
    const main = draft.mainEmployer === 'YES';
    const { payroll } = person;
    return (
        <HrDialog
            id="erp-year-prepare"
            title={t('erp.payrollYear.prepare.title', { name: person.name ?? t('erp.hr.common.nameUnknown'), year: person.taxYear })}
            description={t('erp.payrollYear.prepare.desc')}
            submitLabel={t('erp.payrollYear.prepare.submit')}
            size="lg"
            version={null}
            send={() => {
                const made = factsOf(draft, payroll);
                if ('problem' in made) return t(`erp.payrollYear.form.problem.${made.problem}`);
                const body = { bookId: year.bookId, taxYear: year.taxYear, employeeId: person.employeeId, facts: made.facts };
                return send(`${YEAR_PATH}/settlements`, { ...body, commandId: commandIdFor(body) });
            }}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
            refusalExtra={(details) => {
                const found = blockersIn(details);
                return found.length === 0 ? null : (
                    <ul className="list-disc pl-5" id="erp-year-prepare-blockers">
                        {found.map((f) => (
                            <li key={`${f.code}-${f.about ?? ''}`}>
                                {f.about ? t('erp.payrollYear.findingAbout', { about: t(f.about === 'debts' ? 'erp.payrollYear.form.debts' : `erp.payrollYear.relief.${f.about}`), finding: t(`erp.payrollYear.finding.${f.code}`) }) : t(`erp.payrollYear.finding.${f.code}`)}
                            </li>
                        ))}
                    </ul>
                );
            }}
        >
            <PayrollFigures payroll={payroll} />
            <div className="space-y-default">
                <div className="grid grid-cols-1 gap-default sm:grid-cols-3">
                    {(['firstName', 'middleName', 'familyName'] as const).map((part) => (
                        <TextField key={part} id={`erp-year-${part}`} label={t(`erp.payrollYear.form.${part}`)} value={draft[part]} max={50} required={part !== 'middleName'} onChange={(value) => set({ [part]: value })} />
                    ))}
                </div>
                <p className="text-xs text-content-muted">{t('erp.payrollYear.form.nameHint', { name: person.statutoryName ?? t('erp.hr.common.notSet') })}</p>
                <ChoiceField
                    id="erp-year-main"
                    label={t('erp.payrollYear.form.mainEmployer')}
                    description={t('erp.payrollYear.form.mainEmployerHint', { day: formatDate(year.days.yearEnd) })}
                    options={(['YES', 'NO'] as const).map((value) => ({ value, label: t(`erp.payrollYear.main.${value}`) }))}
                    value={draft.mainEmployer}
                    onChange={(value) => set({ mainEmployer: value as YearDraft['mainEmployer'] })}
                />
                {main && !person.employedAtYearEnd && (
                    <InlineNotice variant="warning" id="erp-year-left">
                        {t('erp.payrollYear.finding.NOT_EMPLOYED_AT_YEAR_END')}
                    </InlineNotice>
                )}
                <TextField id="erp-year-reference" label={t('erp.payrollYear.form.reference')} hint={t('erp.payrollYear.form.referenceHint')} value={draft.statementReference} max={200} required onChange={(statementReference) => set({ statementReference })} />
            </div>
            {draft.mainEmployer !== '' && <Reliefs draft={draft} set={set} main={main} year={year} />}
            {main && <Others draft={draft} set={set} />}
            {(payroll.exemptMinor > 0 || payroll.typedReliefMinor > 0 || payroll.sickPayMinor > 0) && <Unsorted draft={draft} set={set} payroll={payroll} />}
            {main && (
                <ChoiceField
                    id="erp-year-rounding"
                    label={t('erp.payrollYear.form.rounding')}
                    description={t('erp.payrollYear.form.roundingHint')}
                    options={(['WHOLE_EURO', 'EXACT'] as const).map((value) => ({ value, label: t(`erp.payrollYear.rounding.${value}`) }))}
                    value={draft.rounding}
                    onChange={(value) => set({ rounding: value as YearDraft['rounding'] })}
                />
            )}
        </HrDialog>
    );
}

type Setter = (part: Partial<YearDraft>) => void;

function TextField({ id, label, hint, value, max, required = false, money = false, onChange }: { id: string; label: string; hint?: string; value: string; max?: number; required?: boolean; money?: boolean; onChange: (value: string) => void }) {
    return (
        <FormField label={label} description={hint} required={required}>
            <Input id={id} value={value} maxLength={max ?? 12} autoComplete="off" inputMode={money ? 'decimal' : undefined} onChange={(e) => onChange(e.target.value)} />
        </FormField>
    );
}

function Reliefs({ draft, set, main, year }: { draft: YearDraft; set: Setter; main: boolean; year: YearOverview }) {
    const { t } = usePayrollWords();
    const change = (relief: DraftRelief, part: Partial<ReliefDraft>) => set({ reliefs: { ...draft.reliefs, [relief]: { ...draft.reliefs[relief], ...part } } });
    // An employer who does not settle still states what it withheld for donations.
    const offered = main ? DRAFT_RELIEFS : (['donations'] as const);
    const claimed = offered.some((r) => draft.reliefs[r].on);
    return (
        <section className="space-y-default" aria-labelledby="erp-year-reliefs-heading">
            <div className="space-y-tight">
                <Heading level={3} id="erp-year-reliefs-heading">
                    {t('erp.payrollYear.reliefs.title')}
                </Heading>
                <p className="text-sm text-content-muted">{main ? t('erp.payrollYear.reliefs.how', { from: formatDate(year.days.papersFrom), to: formatDate(year.days.yearEnd) }) : t('erp.payrollYear.reliefs.otherOnly')}</p>
            </div>
            {offered.map((relief) => {
                const r = draft.reliefs[relief];
                return (
                    <div key={relief} className="space-y-compact">
                        <Acknowledge id={`erp-year-relief-${relief}`} checked={r.on} onChange={(on) => change(relief, { on })} label={t(`erp.payrollYear.relief.${relief}`)} />
                        {r.on && (
                            <div className="grid grid-cols-1 gap-default border-l border-border-subtle pl-4 sm:grid-cols-2">
                                {isOneOf(PAID_RELIEFS, relief) && <TextField id={`erp-year-${relief}-amount`} label={t('erp.payrollYear.form.paid')} value={r.amount} money required onChange={(amount) => change(relief, { amount })} />}
                                {isOneOf(COUNTED_RELIEFS, relief) && <TextField id={`erp-year-${relief}-count`} label={t('erp.payrollYear.form.children')} value={r.count} max={2} money required onChange={(count) => change(relief, { count })} />}
                                {relief === 'donations' &&
                                    DONATION_CODES.map((c) => (
                                        <TextField key={c} id={`erp-year-donation-${c}`} label={t(`erp.payrollYear.donation.${c}`)} value={r.donations[c]} money onChange={(value) => change(relief, { donations: { ...r.donations, [c]: value } })} />
                                    ))}
                                <DayField id={`erp-year-${relief}-paper`} label={t('erp.payrollYear.form.paperOn')} value={r.paperOn} onChange={(paperOn) => change(relief, { paperOn })} required={main} />
                            </div>
                        )}
                    </div>
                );
            })}
            {main && claimed && (
                <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                    <ChoiceField
                        id="erp-year-debts"
                        label={t('erp.payrollYear.form.debts')}
                        description={t('erp.payrollYear.form.debtsHint')}
                        options={(['NONE', 'WILL_FILE_RETURN'] as const).map((value) => ({ value, label: t(`erp.payrollYear.debts.${value}`) }))}
                        value={draft.debts}
                        onChange={(value) => set({ debts: value as YearDraft['debts'] })}
                    />
                    <DayField id="erp-year-debts-paper" label={t('erp.payrollYear.form.debtsPaperOn')} value={draft.debtsPaperOn} onChange={(debtsPaperOn) => set({ debtsPaperOn })} required />
                </div>
            )}
        </section>
    );
}

function Others({ draft, set }: { draft: YearDraft; set: Setter }) {
    const { t } = usePayrollWords();
    const change = (key: number, part: Partial<OtherDraft>) => set({ others: draft.others.map((o) => (o.key === key ? { ...o, ...part } : o)) });
    return (
        <section className="space-y-default" aria-labelledby="erp-year-others-heading">
            <div className="space-y-tight">
                <Heading level={3} id="erp-year-others-heading">
                    {t('erp.payrollYear.others.title')}
                </Heading>
                <p className="text-sm text-content-muted">{t('erp.payrollYear.others.how')}</p>
            </div>
            {draft.others.map((o, at) => (
                <div key={o.key} role="group" aria-label={t('erp.payrollYear.others.one', { number: at + 1 })} className="space-y-compact border-l border-border-subtle pl-4">
                    <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                        <TextField id={`erp-year-other-${at}-id`} label={t('erp.payrollYear.others.id')} value={o.employerId} max={10} required onChange={(employerId) => change(o.key, { employerId })} />
                        <TextField id={`erp-year-other-${at}-name`} label={t('erp.payrollYear.others.name')} value={o.name} max={150} required onChange={(name) => change(o.key, { name })} />
                        <TextField id={`erp-year-other-${at}-reference`} label={t('erp.payrollYear.others.reference')} value={o.reference} max={200} required onChange={(reference) => change(o.key, { reference })} />
                        {OTHER_AMOUNTS.map((a) => (
                            <TextField key={a} id={`erp-year-other-${at}-${a}`} label={t(`erp.payrollYear.others.${a}`)} value={o.amounts[a]} money onChange={(value) => change(o.key, { amounts: { ...o.amounts, [a]: value } })} />
                        ))}
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => set({ others: draft.others.filter((x) => x.key !== o.key) })} id={`erp-year-other-${at}-remove`}>
                        {t('erp.payrollYear.others.remove', { number: at + 1 })}
                    </Button>
                </div>
            ))}
            {draft.others.length < OTHERS_MAX && (
                <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => set({ others: [...draft.others, emptyOther(Math.max(-1, ...draft.others.map((o) => o.key)) + 1)] })} id="erp-year-other-add">
                    {t('erp.payrollYear.others.add')}
                </Button>
            )}
        </section>
    );
}

/** What payroll holds without saying what it is: money that was not taxed, a relief kept as an amount, and sick pay. */
function Unsorted({ draft, set, payroll }: { draft: YearDraft; set: Setter; payroll: YearPersonView['payroll'] }) {
    const { t, amount } = usePayrollWords();
    return (
        <section className="space-y-default" aria-labelledby="erp-year-unsorted-heading">
            <Heading level={3} id="erp-year-unsorted-heading">
                {t('erp.payrollYear.unsorted.title')}
            </Heading>
            {payroll.sickPayMinor > 0 && (
                <ChoiceField
                    id="erp-year-sick-pay"
                    label={t('erp.payrollYear.form.sickPay')}
                    description={t('erp.payrollYear.form.sickPayHint', { amount: amount(payroll.sickPayMinor) })}
                    options={(['TAXED', 'EXEMPT'] as const).map((value) => ({ value, label: t(`erp.payrollYear.sickPay.${value}`) }))}
                    value={draft.sickPay}
                    onChange={(value) => set({ sickPay: value as YearDraft['sickPay'] })}
                />
            )}
            {payroll.exemptMinor > 0 && (
                <div className="space-y-compact" id="erp-year-untaxed">
                    <p className="text-sm text-content-muted">{t('erp.payrollYear.unsorted.untaxed', { amount: amount(payroll.exemptMinor) })}</p>
                    <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                        {UNTAXED_SORTS.map((c) => (
                            <TextField key={c} id={`erp-year-untaxed-${c}`} label={t(`erp.payrollYear.untaxed.${c}`)} value={draft.untaxed[c]} money onChange={(value) => set({ untaxed: { ...draft.untaxed, [c]: value } })} />
                        ))}
                    </div>
                </div>
            )}
            {payroll.typedReliefMinor > 0 && (
                <div className="space-y-compact" id="erp-year-typed">
                    <p className="text-sm text-content-muted">{t('erp.payrollYear.unsorted.typed', { amount: amount(payroll.typedReliefMinor) })}</p>
                    <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                        {MONTHLY_RELIEFS.map((r) => (
                            <TextField key={r} id={`erp-year-typed-${r}`} label={t(`erp.payrollYear.relief.${r}`)} value={draft.typed[r]} money onChange={(value) => set({ typed: { ...draft.typed, [r]: value } })} />
                        ))}
                    </div>
                </div>
            )}
        </section>
    );
}
