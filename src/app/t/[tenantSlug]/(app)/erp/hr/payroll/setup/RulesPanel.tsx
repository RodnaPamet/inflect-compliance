'use client';

/**
 * The statutory figures payroll uses (Inflect Business P23.1): each rule set,
 * the months it covers, where every figure was read, and who reviewed it. A
 * run is refused until somebody who approves payroll has recorded a review of
 * exactly these figures.
 */
import { useState } from 'react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { PayrollRulesetsView } from '@/app-layer/usecases/erp/hr/payroll/rule-reviews';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate, formatMonthYear } from '@inflect/ui/lib/format-date';
import { Facts } from '../../Facts';
import { HrDialog } from '../../HrDialog';
import { useHrSend } from '../../use-hr-ui';
import { monthInText, nightRateText, PAYROLL_PATH, rateText } from '../payroll-ui';
import { usePayrollWords } from '../use-payroll';

type RulesetRow = PayrollRulesetsView['rulesets'][number];
type Reviewed = Pick<RulesetRow, 'latestReview' | 'approved'>;

export function RulesPanel({ bookId }: { bookId: string }) {
    const { t } = usePayrollWords();
    const { data, error, mutate } = useTenantSWR<PayrollRulesetsView>(`${PAYROLL_PATH}/rules?bookId=${bookId}`);
    const [reviewing, setReviewing] = useState<string | null>(null);
    if (error && !data) return <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice>;
    if (!data) return <p className="text-sm text-content-muted">{t('erp.hr.common.loading')}</p>;
    const asked = [...data.rulesets, data.taxDays].find((r) => r.rules.code === reviewing);
    return (
        <div className="space-y-section" id="erp-payroll-rules">
            <p className="text-sm text-content-muted">{t('erp.payroll.rules.intro')}</p>
            {data.rulesets.map((row) => (
                <RulesetCard key={row.rules.code} row={row} mayReview={data.can.review} onReview={() => setReviewing(row.rules.code)} />
            ))}
            <TaxDaysCard row={data.taxDays} mayReview={data.can.review} onReview={() => setReviewing(data.taxDays.rules.code)} />
            {asked && <ReviewModal bookId={bookId} code={asked.rules.code} rulesetHash={asked.rulesetHash} onClose={() => setReviewing(null)} onReread={() => void mutate()} />}
        </div>
    );
}

/** The title of a card, whether an accountant confirmed what is in it, and the button to say so. */
function ReviewHead({ id, title, row, mayReview, onReview }: { id: string; title: string; row: Reviewed; mayReview: boolean; onReview: () => void }) {
    const { t } = usePayrollWords();
    const state = row.approved ? 'approved' : row.latestReview?.verdict === 'REJECTED' ? 'rejected' : 'waiting';
    return (
        <div className="flex flex-wrap items-center justify-between gap-compact">
            <span className="flex flex-wrap items-center gap-compact">
                <Heading level={2} id={id}>
                    {title}
                </Heading>
                <StatusBadge variant={state === 'approved' ? 'success' : state === 'rejected' ? 'error' : 'warning'} size="sm">
                    {t(`erp.payroll.rules.state.${state}`)}
                </StatusBadge>
            </span>
            {mayReview && (
                <Button variant="secondary" size="sm" onClick={onReview} id={`${id}-review`}>
                    {t('erp.payroll.rules.review')}
                </Button>
            )}
        </div>
    );
}

function LatestReview({ row: { latestReview } }: { row: Reviewed }) {
    const { t } = usePayrollWords();
    if (!latestReview) return null;
    return (
        <p className="text-sm text-content-muted">
            {t(`erp.payroll.rules.reviewed.${latestReview.verdict}`, {
                name: latestReview.reviewedByName ?? t('erp.payroll.common.unknownPerson'),
                day: formatDate(latestReview.reviewedAt),
                evidence: latestReview.evidenceReference,
            })}
        </p>
    );
}

/** What happens to a due day nobody works on. A review of it is evidence: no pay run waits for it. */
function TaxDaysCard({ row, mayReview, onReview }: { row: PayrollRulesetsView['taxDays']; mayReview: boolean; onReview: () => void }) {
    const { t } = usePayrollWords();
    const id = `erp-payroll-rules-${row.rules.code}`;
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby={id}>
            <ReviewHead id={id} title={t('erp.payroll.taxDays.title')} row={row} mayReview={mayReview} onReview={onReview} />
            <LatestReview row={row} />
            <Facts
                items={[
                    { label: t('erp.payroll.taxDays.moves'), value: row.rules.moves.map((duty) => t(`erp.payroll.taxDays.duty.${duty}`)).join(', ') },
                    { label: t('erp.payroll.taxDays.warns'), value: row.rules.warns.map((w) => t('erp.payroll.taxDays.onDay', { duty: t(`erp.payroll.taxDays.duty.${w.duty}`), day: w.day })).join(', ') },
                    { label: t('erp.payroll.rules.code'), value: row.rules.code },
                ]}
            />
            <p className="text-sm text-content-muted">{t('erp.payroll.taxDays.hint')}</p>
        </section>
    );
}

function RulesetCard({ row, mayReview, onReview }: { row: RulesetRow; mayReview: boolean; onReview: () => void }) {
    const { t, locale, amount } = usePayrollWords();
    const { rules } = row;
    const id = `erp-payroll-rules-${rules.code}`;
    const { childRelief, foodVouchers, accidentBpByDivision } = rules;
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby={id}>
            <ReviewHead
                id={id} title={t('erp.payroll.rules.months', { from: formatMonthYear(`${rules.validFrom}-01`), to: monthInText(rules.validTo) })}
                row={row} mayReview={mayReview} onReview={onReview}
            />
            {!row.approved && (
                <InlineNotice variant="warning" title={t('erp.payroll.rules.notReviewedTitle')}>
                    {t('erp.payroll.rules.notReviewed')}
                </InlineNotice>
            )}
            <LatestReview row={row} />
            <Facts
                items={[
                    { label: t('erp.payroll.rule.minimumWageMinor'), value: amount(rules.minimumWageMinor) },
                    ...(rules.minimumHourlyMinor === undefined ? [] : [{ label: t('erp.payroll.rule.minimumHourlyMinor'), value: amount(rules.minimumHourlyMinor) }]),
                    { label: t('erp.payroll.rule.maximumBaseMinor'), value: amount(rules.maximumBaseMinor) },
                    { label: t('erp.payroll.rule.selfInsuredMinimumMinor'), value: amount(rules.selfInsuredMinimumMinor) },
                    { label: t('erp.payroll.rule.incomeTaxBp'), value: rateText(rules.incomeTaxBp, locale) },
                    { label: t('erp.payroll.rule.health'), value: t('erp.payroll.rules.split', { employer: rateText(rules.healthEmployerBp, locale), employee: rateText(rules.healthEmployeeBp, locale) }) },
                    { label: t('erp.payroll.rule.employerSickDays'), value: t('erp.payroll.rules.sickPay', { days: rules.employerSickDays, rate: rateText(rules.employerSickPayBp, locale) }) },
                    ...(rules.employerSickPayUntaxed ? [{ label: t('erp.payroll.rule.employerSickPayUntaxed'), value: t('erp.payroll.rules.untaxed') }] : []),
                    { label: t('erp.payroll.rule.unpaidLeaveHealthBp'), value: rateText(rules.unpaidLeaveHealthBp, locale) },
                    { label: t('erp.payroll.rule.minimumOvertimeBp'), value: rateText(rules.minimumOvertimeBp, locale) },
                    ...(rules.minimumRestDayOvertimeBp === undefined ? [] : [{ label: t('erp.payroll.rule.minimumRestDayOvertimeBp'), value: rateText(rules.minimumRestDayOvertimeBp, locale) }]),
                    { label: t('erp.payroll.rule.minimumHolidayBp'), value: rateText(rules.minimumHolidayBp, locale) },
                    { label: t('erp.payroll.rule.minimumNightPerHourMilli'), value: nightRateText(rules.minimumNightPerHourMilli, locale) },
                    { label: t('erp.payroll.rule.workAccident'), value: t('erp.payroll.rules.range', { from: rateText(rules.workAccidentMinBp, locale), to: rateText(rules.workAccidentMaxBp, locale) }) },
                    ...(childRelief
                        ? [
                              { label: t('erp.payroll.rule.childRelief'), value: childRelief.byChildrenMinor.map((minor) => amount(minor)).join(', ') },
                              { label: t('erp.payroll.rule.disabledChild'), value: amount(childRelief.disabledChildMinor) },
                          ]
                        : []),
                    ...(rules.reducedCapacityReliefMinor === undefined ? [] : [{ label: t('erp.payroll.rule.reducedCapacityReliefMinor'), value: amount(rules.reducedCapacityReliefMinor) }]),
                    ...(foodVouchers
                        ? [{ label: t('erp.payroll.rule.foodVouchers'), value: t('erp.payroll.rules.vouchers', { untaxed: amount(foodVouchers.untaxedMinor), maximum: amount(foodVouchers.maximumMinor), rate: rateText(foodVouchers.taxBp, locale) }) }]
                        : []),
                    { label: t('erp.payroll.rules.code'), value: rules.code },
                ]}
            />
            <Accordion type="multiple">
                {accidentBpByDivision && (
                    <AccordionItem value="accident">
                        <AccordionTrigger>{t('erp.payroll.rules.accident')}</AccordionTrigger>
                        <AccordionContent>
                            <ul className="space-y-tight text-sm text-content-muted">
                                {[...Map.groupBy(Object.entries(accidentBpByDivision), ([, bp]) => bp)].sort(([a], [b]) => a - b).map(([bp, of]) => (
                                    <li key={bp}>{t('erp.payroll.rules.accidentRow', { rate: rateText(bp, locale), divisions: of.map(([division]) => division).sort().join(', ') })}</li>
                                ))}
                            </ul>
                        </AccordionContent>
                    </AccordionItem>
                )}
                <AccordionItem value="schedules">
                    <AccordionTrigger>{t('erp.payroll.rules.schedules')}</AccordionTrigger>
                    <AccordionContent>
                        <div className="space-y-default">
                            <p className="text-sm text-content-muted">
                                {t('erp.payroll.rules.roundedTogether', { funds: rules.roundedTogether.map((f) => t(`erp.payroll.fund.${f}`)).join(', ') })}
                            </p>
                            {Object.entries(rules.schedules).map(([key, funds]) => {
                                const [category, cohort] = key.split(':');
                                return (
                                    <div key={key} className="space-y-tight text-sm">
                                        <p className="font-medium text-content-default">
                                            {t(`erp.payroll.category.${category}`)}, {t(`erp.payroll.cohortBorn.${cohort}`)}
                                        </p>
                                        <ul className="space-y-tight text-content-muted">
                                            {funds.map((f) => (
                                                <li key={f.fund}>
                                                    {t(`erp.payroll.fund.${f.fund}`)}: {t('erp.payroll.rules.split', { employer: rateText(f.employerBp, locale), employee: rateText(f.employeeBp, locale) })}
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                );
                            })}
                        </div>
                    </AccordionContent>
                </AccordionItem>
                <AccordionItem value="sources">
                    <AccordionTrigger>{t('erp.payroll.rules.sources')}</AccordionTrigger>
                    <AccordionContent>
                        <ul className="space-y-tight text-sm">
                            {rules.sources.map((s, at) => (
                                <li key={`${s.rule}-${at}`} className="break-words">
                                    <a href={`https://${s.url}`} target="_blank" rel="noopener noreferrer" className="text-content-link hover:underline">
                                        {s.citation}
                                    </a>
                                </li>
                            ))}
                        </ul>
                    </AccordionContent>
                </AccordionItem>
            </Accordion>
        </section>
    );
}

function ReviewModal({ bookId, code, rulesetHash, onClose, onReread }: { bookId: string; code: string; rulesetHash: string; onClose: () => void; onReread: () => void }) {
    const { t } = usePayrollWords();
    const send = useHrSend();
    const [verdict, setVerdict] = useState('');
    const [evidence, setEvidence] = useState('');
    // The figures on screen when the dialog opened: a review is of these and no others.
    const [hash] = useState(rulesetHash);
    return (
        <HrDialog
            id="erp-payroll-review"
            title={t('erp.payroll.rules.reviewTitle', { code })}
            description={t('erp.payroll.rules.reviewDesc')}
            submitLabel={t('erp.payroll.rules.reviewSubmit')}
            version={null}
            send={() => {
                if (!verdict) return t('erp.payroll.rules.verdictMissing');
                if (evidence.trim().length < 3) return t('erp.payroll.common.referenceMissing');
                return send(`${PAYROLL_PATH}/rules`, { bookId, rulesetCode: code, rulesetHash: hash, verdict, evidenceReference: evidence.trim() });
            }}
            onDone={() => {
                onReread();
                onClose();
            }}
            onReread={onReread}
            onClose={onClose}
        >
            <RadioGroup value={verdict} onValueChange={setVerdict} className="space-y-tight" aria-label={t('erp.payroll.rules.verdict')}>
                {(['APPROVED', 'REJECTED'] as const).map((value) => (
                    <label key={value} className="flex cursor-pointer items-center gap-tight text-sm text-content-default">
                        <RadioGroupItem value={value} id={`erp-payroll-review-${value}`} />
                        {t(`erp.payroll.rules.verdictOption.${value}`)}
                    </label>
                ))}
            </RadioGroup>
            <FormField label={t('erp.payroll.rules.evidence')} required description={t('erp.payroll.rules.evidenceHint')}>
                <Input id="erp-payroll-review-evidence" value={evidence} maxLength={500} onChange={(e) => setEvidence(e.target.value)} />
            </FormField>
        </HrDialog>
    );
}
