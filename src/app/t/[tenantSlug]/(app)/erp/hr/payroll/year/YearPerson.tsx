'use client';

/**
 * One person's year (Inflect Business P32.3): what payroll holds, and the
 * settlement with every figure, paper and choice behind it. An act takes the
 * sheet's place while it is open, and gives it back.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { YearOverview, YearPersonRow, YearPersonView, YearSettlementView } from '@/app-layer/usecases/erp/hr/year-end/views';
import { DONATION_CODES, type YearFacts } from '@/lib/erp/hr/year-end/contract';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { saveBlob } from '@/lib/save-blob';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Facts, type Fact } from '../../Facts';
import { usePayrollWords } from '../use-payroll';
import { SettleYearModal } from './SettleYearModal';
import { differenceKey, settlementPath, YEAR_PATH, YEAR_STATUS_VARIANT, yearQuery } from './year-ui';
import { ApproveSettlementModal, DifferenceModal, DiscardYearModal } from './YearSteps';

type Act = 'prepare' | 'approve' | 'discard' | 'difference';

export function YearPerson({ row, year, today, onClose, onReread }: { row: YearPersonRow; year: YearOverview; today: string; onClose: () => void; onReread: () => void }) {
    const { t } = usePayrollWords();
    const [act, setAct] = useState<Act | null>(null);
    const settlement = useTenantSWR<YearSettlementView>(row.settlementId ? settlementPath(row.settlementId) : null, { keepPreviousData: false });
    // Payroll's own figures: what a first settlement starts from, and every later one again.
    const person = useTenantSWR<YearPersonView>(!row.settlementId || act === 'prepare' ? `${YEAR_PATH}/people/${row.employeeId}?${yearQuery(year.bookId, year.taxYear)}` : null, { keepPreviousData: false });
    const s = settlement.data;
    const reread = () => {
        void settlement.mutate();
        onReread();
    };
    const back = () => setAct(null);
    const dialog = { onClose: back, onReread: reread, onDone: () => { reread(); back(); } };

    if (act === 'prepare' && person.data) return <SettleYearModal person={person.data} year={year} {...dialog} />;
    if (act === 'approve' && s) return <ApproveSettlementModal s={s} {...dialog} />;
    if (act === 'discard' && s) return <DiscardYearModal what="settlement" path={settlementPath(s.id)} version={s.version} blocked={!s.can.discard} {...dialog} />;
    if (act === 'difference' && s) return <DifferenceModal s={s} days={year.days} today={today} {...dialog} />;

    const title = row.name ?? t('erp.hr.common.nameUnknown');
    const failed = (row.settlementId ? settlement.error && !s : person.error && !person.data) || (act === 'prepare' && person.error);
    const mayPrepare = year.can.prepare && !row.own && (row.settlementId ? s !== undefined && s.status !== 'PREPARED' : person.data?.can.prepare === true);
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('erp.payrollYear.person.subtitle', { year: year.taxYear })} />
            <Sheet.Body>
                {failed && <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice>}
                {!failed && !s && !person.data && (
                    <p className="text-sm text-content-muted" role="status">
                        {t('erp.hr.common.loading')}
                    </p>
                )}
                <div className="space-y-section" id="erp-year-person">
                    {row.own && (
                        <InlineNotice variant="info" id="erp-year-person-own">
                            {t('erp.payrollYear.person.own')}
                        </InlineNotice>
                    )}
                    {!row.settlementId && person.data && <PayrollFigures payroll={person.data.payroll} />}
                    {s && <SettlementBody s={s} />}
                    {(mayPrepare || s?.can.approve || s?.can.discard || s?.can.recordDifference) && (
                        <div className="flex flex-wrap gap-compact" id="erp-year-person-acts">
                            {s?.can.approve && (
                                <Button variant="secondary" size="sm" onClick={() => setAct('approve')} id="erp-year-approve-open">
                                    {t('erp.payrollYear.approve.open')}
                                </Button>
                            )}
                            {s?.can.recordDifference && (
                                <Button variant="secondary" size="sm" onClick={() => setAct('difference')} id="erp-year-difference-open">
                                    {t('erp.payrollYear.money.open')}
                                </Button>
                            )}
                            {mayPrepare && (
                                <Button variant="secondary" size="sm" onClick={() => setAct('prepare')} loading={act === 'prepare' && !person.error} id="erp-year-prepare-open">
                                    {t(row.settlementId ? 'erp.payrollYear.prepare.again' : 'erp.payrollYear.prepare.open')}
                                </Button>
                            )}
                            {s?.can.discard && (
                                <Button variant="secondary" size="sm" onClick={() => setAct('discard')} id="erp-year-discard-open">
                                    {t('erp.payrollYear.discard.open')}
                                </Button>
                            )}
                        </div>
                    )}
                    {s?.can.certificate && <Certificate settlementId={s.id} taxYear={s.taxYear} />}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

export function PayrollFigures({ payroll: p }: { payroll: YearPersonView['payroll'] }) {
    const { t, amount } = usePayrollWords();
    const more = (['sickPayMinor', 'untaxedSickPayMinor', 'exemptMinor', 'vouchersMinor', 'typedReliefMinor'] as const).filter((k) => p[k] !== 0);
    return (
        <section className="space-y-compact" aria-labelledby="erp-year-payroll-heading" id="erp-year-payroll">
            <Heading level={3} id="erp-year-payroll-heading">
                {t('erp.payrollYear.payroll.title')}
            </Heading>
            <Facts items={(['taxableMinor', 'contributionsMinor', 'taxMinor', ...more] as const).map((k) => ({ label: t(`erp.payrollYear.payroll.${k}`), value: amount(p[k]) }))} />
        </section>
    );
}

/** What was worked out, out of what, and who stands behind it. The approver reads the same as the one who prepared it. */
export function SettlementBody({ s }: { s: YearSettlementView }) {
    const { t, amount } = usePayrollWords();
    const settled = s.figures.settled;
    const difference = settled?.differenceMinor ?? 0;
    const donated = settled ? settled.donations : s.figures.donationsWithheld;
    return (
        <div className="space-y-section" id="erp-year-settlement">
            <div className="space-y-compact">
                <span className="flex flex-wrap items-center gap-tight">
                    <StatusBadge variant={YEAR_STATUS_VARIANT[s.status]} size="sm">
                        {t(`erp.payrollYear.status.${s.status}`)}
                    </StatusBadge>
                    <span className="text-xs text-content-muted">{t('erp.payrollYear.revision', { number: s.revision })}</span>
                </span>
                <p className="text-sm text-content-muted">
                    {t('erp.payrollYear.preparedBy', { name: s.preparedByName ?? t('erp.hr.common.nameUnknown'), day: formatDate(s.preparedAt) })}
                    {s.decidedAt && ` ${t(`erp.payrollYear.decidedBy.${s.status}`, { name: s.decidedByName ?? t('erp.hr.common.nameUnknown'), day: formatDate(s.decidedAt) })}`}
                    {s.discardCode && ` ${t(`erp.payrollYear.discard.code.${s.discardCode}`)}`}
                </p>
                {s.outdated && s.status !== 'DISCARDED' && (
                    <InlineNotice variant="warning" id="erp-year-outdated">
                        {t(`erp.payrollYear.outdated.${s.status}`)}
                    </InlineNotice>
                )}
                {s.warningCodes.length > 0 && (
                    <InlineNotice variant="warning" id="erp-year-warnings" title={t('erp.payrollYear.warningsTitle')}>
                        <ul className="space-y-tight">
                            {s.warningCodes.map((code) => (
                                <li key={code}>{t(`erp.payrollYear.finding.${code}`)}</li>
                            ))}
                        </ul>
                    </InlineNotice>
                )}
            </div>
            <section className="space-y-compact" aria-labelledby="erp-year-result-heading" id="erp-year-result">
                <Heading level={3} id="erp-year-result-heading">
                    {t('erp.payrollYear.result.title')}
                </Heading>
                {settled === null && <p className="text-sm text-content-muted">{t('erp.payrollYear.result.notSettled')}</p>}
                <Facts
                    items={[
                        ...(settled
                            ? [
                                  { label: t('erp.payrollYear.result.base'), value: amount(settled.baseMinor) },
                                  ...Object.entries(settled.reliefs).filter(([, minor]) => minor > 0).map(([relief, minor]) => ({ label: t(`erp.payrollYear.relief.${relief}`), value: amount(minor) })),
                              ]
                            : []),
                        ...DONATION_CODES.filter((c) => donated[c] > 0).map((c) => ({ label: t(`erp.payrollYear.donation.${c}`), value: amount(donated[c]) })),
                        ...(settled ? [{ label: t('erp.payrollYear.result.reducedBase'), value: amount(settled.reducedBaseMinor) }, { label: t('erp.payrollYear.result.tax'), value: amount(settled.taxMinor) }] : []),
                        { label: t('erp.payrollYear.result.withheld'), value: amount(s.figures.withheldMinor) },
                        ...(settled ? [{ label: t('erp.payrollYear.col.difference'), value: t(`erp.payrollYear.difference.${differenceKey(difference)}`, { amount: amount(Math.abs(difference)) }), id: 'erp-year-difference' }] : []),
                        ...(s.difference ? [{ label: t('erp.payrollYear.money.became'), value: movedText(s.difference, t, amount), id: 'erp-year-moved' }] : []),
                    ]}
                />
            </section>
            <PayrollFigures payroll={s.figures.payroll} />
            {(s.figures.incomes.length > 1 || s.figures.untaxed.length > 0) && (
                <section className="space-y-compact" aria-labelledby="erp-year-incomes-heading">
                    <Heading level={3} id="erp-year-incomes-heading">
                        {t('erp.payrollYear.incomes.title')}
                    </Heading>
                    <ul className="divide-y divide-border-subtle text-sm">
                        {s.figures.incomes.slice(1).map((i) => (
                            <li key={i.employerId} className="space-y-tight py-2">
                                <span className="block break-words text-content-default">{t('erp.payrollYear.incomes.employer', { name: i.name, id: i.employerId })}</span>
                                <span className="block text-content-muted">{t('erp.payrollYear.incomes.amounts', { income: amount(i.taxableMinor), contributions: amount(i.contributionsMinor), tax: amount(i.taxMinor) })}</span>
                            </li>
                        ))}
                        {s.figures.untaxed.map((u) => (
                            <li key={u.code} className="flex items-baseline justify-between gap-default py-2">
                                <span className="min-w-0 break-words text-content-default">{t(`erp.payrollYear.untaxed.${u.code}`)}</span>
                                <span className="shrink-0 tabular-nums text-content-muted">{amount(u.amountMinor)}</span>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
            <section className="space-y-compact" aria-labelledby="erp-year-stated-heading" id="erp-year-stated">
                <Heading level={3} id="erp-year-stated-heading">
                    {t('erp.payrollYear.stated.title')}
                </Heading>
                <Facts items={statedFacts(s.facts, t)} />
            </section>
        </div>
    );
}

function movedText(d: NonNullable<YearSettlementView['difference']>, t: ReturnType<typeof usePayrollWords>['t'], amount: (minor: number) => string): string {
    if (d.movedOn === null) return t('erp.payrollYear.money.noneMoved', { reference: d.reference });
    return t(d.movedMinor > 0 ? 'erp.payrollYear.money.withheldOn' : 'erp.payrollYear.money.givenBackOn', { amount: amount(Math.abs(d.movedMinor)), day: formatDate(d.movedOn), reference: d.reference });
}

/** The person's statements and papers, so that a second pair of eyes can ask for each. */
function statedFacts(f: YearFacts, t: ReturnType<typeof usePayrollWords>['t']): Fact[] {
    const paper = (on: string | null) => (on === null ? t('erp.payrollYear.stated.paperMissing') : t('erp.payrollYear.stated.paper', { day: formatDate(on) }));
    const reliefs = (['capacity', 'insurance', 'lifeHealth', 'retirement', 'donations', 'children', 'disabledChildren'] as const).flatMap((r) => {
        const held = f[r];
        return held === null ? [] : [{ label: t(`erp.payrollYear.relief.${r}`), value: 'count' in held ? t('erp.payrollYear.stated.counted', { count: held.count, paper: paper(held.paperOn) }) : paper(held.paperOn) }];
    });
    return [
        { label: t('erp.payrollYear.form.name'), value: [f.firstName, f.middleName, f.familyName].filter(Boolean).join(' ') },
        { label: t('erp.payrollYear.form.mainEmployer'), value: t(`erp.payrollYear.main.${f.mainEmployer ? 'YES' : 'NO'}`) },
        { label: t('erp.payrollYear.form.reference'), value: f.statementReference },
        ...(f.debts ? [{ label: t('erp.payrollYear.form.debts'), value: `${t(`erp.payrollYear.debts.${f.debts}`)} ${paper(f.debtsPaperOn)}` }] : []),
        ...reliefs,
        ...f.otherEmployers.map((o, i) => ({ label: t('erp.payrollYear.stated.certificateOf', { number: i + 1, name: o.name }), value: o.reference })),
        ...(f.sickPay ? [{ label: t('erp.payrollYear.form.sickPay'), value: t(`erp.payrollYear.sickPay.${f.sickPay}`) }] : []),
        ...(f.rounding ? [{ label: t('erp.payrollYear.form.rounding'), value: t(`erp.payrollYear.rounding.${f.rounding}`) }] : []),
    ];
}

function Certificate({ settlementId, taxYear }: { settlementId: string; taxYear: number }) {
    const { t } = usePayrollWords();
    const apiUrl = useTenantApiUrl();
    const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
    async function save() {
        setState('busy');
        try {
            const res = await fetch(apiUrl(`${settlementPath(settlementId)}/certificate`));
            if (res.ok) saveBlob(await res.blob(), `income-certificate-${taxYear}.pdf`);
            setState(res.ok ? 'idle' : 'failed');
        } catch {
            setState('failed');
        }
    }
    return (
        <section className="space-y-compact" aria-labelledby="erp-year-certificate-heading">
            <Heading level={3} id="erp-year-certificate-heading">
                {t('erp.payrollYear.certificate.title')}
            </Heading>
            <p className="text-sm text-content-muted">{t('erp.payrollYear.certificate.how')}</p>
            <Button variant="secondary" size="sm" onClick={() => void save()} loading={state === 'busy'} disabled={state === 'busy'} id="erp-year-certificate">
                {t('erp.payrollYear.certificate.save')}
            </Button>
            {state === 'failed' && (
                <p className="text-sm text-content-error" role="alert">
                    {t('erp.official.downloadFailed')}
                </p>
            )}
        </section>
    );
}
