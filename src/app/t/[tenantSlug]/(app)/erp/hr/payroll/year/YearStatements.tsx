'use client';

/**
 * The yearly statement of чл. 73, ал. 6 (Inflect Business P32.3): made when
 * everybody's year is settled, approved by a second person, saved as a file
 * for НАП's own program, and answered by НАП. A correction holds only the
 * people who changed since НАП accepted them.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { YearOverview, YearStatementRow, YearStatementView } from '@/app-layer/usecases/erp/hr/year-end/views';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ChoiceField } from '../../../tax/fields';
import { DayField } from '../../DayField';
import { Facts } from '../../Facts';
import { HrDialog } from '../../HrDialog';
import { OfficialFiles } from '../../OfficialFiles';
import { useCommandId, useHrSend } from '../../use-hr-ui';
import { usePayrollWords } from '../use-payroll';
import { differenceKey, gapsIn, RESULT_VARIANT, statementPath, YEAR_PATH, YEAR_STATUS_VARIANT } from './year-ui';
import { AcceptWarnings, DiscardYearModal, type YearStepProps } from './YearSteps';

export function YearStatements({ year, today, onReread }: { year: YearOverview; today: string; onReread: () => void }) {
    const { t } = usePayrollWords();
    const [preparing, setPreparing] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    return (
        <section className="space-y-default" aria-labelledby="erp-year-statements-heading" id="erp-year-statements">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Heading level={2} id="erp-year-statements-heading">
                    {t('erp.yearEnd.statement.title')}
                </Heading>
                {year.can.prepareStatement && (
                    <Button variant="secondary" size="sm" onClick={() => setPreparing(true)} id="erp-year-statement-prepare-open">
                        {t(year.statements.some((s) => s.result === 'ACCEPTED') ? 'erp.yearEnd.statement.correct' : 'erp.yearEnd.statement.open')}
                    </Button>
                )}
            </div>
            <p className="text-sm text-content-muted">{t('erp.yearEnd.statement.terms', { by: formatDate(year.days.statementBy), correct: formatDate(year.days.correctBy) })}</p>
            {year.statements.length === 0 && <p className="text-sm text-content-muted">{t('erp.yearEnd.statement.none')}</p>}
            {year.statements.length > 0 && (
                <ul className="divide-y divide-border-subtle">
                    {year.statements.map((s) => (
                        <li key={s.id} className="flex flex-wrap items-center justify-between gap-compact py-3">
                            <span className="flex min-w-0 flex-wrap items-center gap-tight text-sm text-content-default">
                                {t('erp.yearEnd.statement.row', { number: s.sequence, people: s.peopleCount, day: formatDate(s.preparedAt) })}
                                <StatementBadges s={s} />
                            </span>
                            <Button variant="ghost" size="sm" onClick={() => setOpenId(s.id)} id={`erp-year-statement-${s.sequence}`} aria-label={t('erp.yearEnd.statement.seeNamed', { number: s.sequence })}>
                                {t('erp.yearEnd.statement.see')}
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            {preparing && (
                <PrepareStatementModal
                    year={year}
                    onClose={() => setPreparing(false)}
                    onReread={onReread}
                    onPrepared={(id) => {
                        setPreparing(false);
                        onReread();
                        setOpenId(id);
                    }}
                />
            )}
            {openId && <Statement key={openId} id={openId} today={today} onClose={() => setOpenId(null)} onReread={onReread} />}
        </section>
    );
}

function StatementBadges({ s }: { s: YearStatementRow }) {
    const { t } = usePayrollWords();
    return (
        <>
            <StatusBadge variant={YEAR_STATUS_VARIANT[s.status]} size="sm">
                {t(`erp.yearEnd.status.${s.status}`)}
            </StatusBadge>
            {s.result && (
                <StatusBadge variant={RESULT_VARIANT[s.result]} size="sm">
                    {t(`erp.yearEnd.statement.result.${s.result}`)}
                </StatusBadge>
            )}
        </>
    );
}

function PrepareStatementModal({ year, onClose, onReread, onPrepared }: { year: YearOverview; onClose: () => void; onReread: () => void; onPrepared: (id: string) => void }) {
    const { t } = usePayrollWords();
    const send = useHrSend();
    const commandIdFor = useCommandId();
    return (
        <HrDialog
            id="erp-year-statement-prepare"
            title={t('erp.yearEnd.statement.prepareTitle', { year: year.taxYear })}
            description={t('erp.yearEnd.statement.prepareDesc')}
            submitLabel={t('erp.yearEnd.statement.prepareSubmit')}
            version={null}
            send={() => {
                const body = { bookId: year.bookId, taxYear: year.taxYear };
                return send(`${YEAR_PATH}/statements`, { ...body, commandId: commandIdFor(body) });
            }}
            onDone={(body) => onPrepared((body as { id: string }).id)}
            onReread={onReread}
            onClose={onClose}
            refusalExtra={(details) => {
                const gaps = gapsIn(details);
                return gaps.length === 0 ? null : (
                    <ul className="list-disc pl-5" id="erp-year-statement-gaps">
                        {gaps.map((g) => (
                            <li key={`${g.employeeId}-${g.code}`}>{t('erp.yearEnd.statement.gapOf', { name: g.name ?? t('erp.hr.common.nameUnknown'), gap: t(`erp.yearEnd.statement.gap.${g.code}`) })}</li>
                        ))}
                    </ul>
                );
            }}
        >
            <p className="text-sm text-content-default">{t('erp.yearEnd.statement.prepareHow')}</p>
        </HrDialog>
    );
}

type Act = 'approve' | 'discard' | 'result';

function Statement({ id, today, onClose, onReread }: { id: string; today: string; onClose: () => void; onReread: () => void }) {
    const { t, amount } = usePayrollWords();
    const [act, setAct] = useState<Act | null>(null);
    const { data: s, error, mutate } = useTenantSWR<YearStatementView>(statementPath(id), { keepPreviousData: false });
    const reread = () => {
        void mutate();
        onReread();
    };
    const dialog = { onClose: () => setAct(null), onReread: reread, onDone: () => { reread(); setAct(null); } };
    if (s && act === 'approve') return <ApproveStatementModal s={s} {...dialog} />;
    if (s && act === 'discard') return <DiscardYearModal what="statement" path={statementPath(s.id)} version={s.version} blocked={!s.can.discard} {...dialog} />;
    if (s && act === 'result') return <ResultModal s={s} today={today} {...dialog} />;
    const title = t('erp.yearEnd.statement.title');
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={s && t('erp.yearEnd.statement.row', { number: s.sequence, people: s.peopleCount, day: formatDate(s.preparedAt) })} />
            <Sheet.Body>
                {!s && (
                    <p className="text-sm text-content-muted" role="status">
                        {t(error ? 'erp.hr.common.loadFailed' : 'erp.hr.common.loading')}
                    </p>
                )}
                {s && (
                    <div className="space-y-section" id="erp-year-statement">
                        <div className="space-y-compact">
                            <span className="flex flex-wrap items-center gap-tight">
                                <StatementBadges s={s} />
                            </span>
                            <p className="text-sm text-content-muted">
                                {t('erp.yearEnd.preparedBy', { name: s.preparedByName ?? t('erp.hr.common.nameUnknown'), day: formatDate(s.preparedAt) })}
                                {s.resultOn && ` ${t('erp.yearEnd.statement.answered', { day: formatDate(s.resultOn), reference: s.resultReference ?? '' })}`}
                            </p>
                        </div>
                        <StatementBody s={s} />
                        {(s.can.approve || s.can.discard || s.can.recordResult) && (
                            <div className="flex flex-wrap gap-compact">
                                {s.can.approve && (
                                    <Button variant="secondary" size="sm" onClick={() => setAct('approve')} id="erp-year-statement-approve-open">
                                        {t('erp.yearEnd.approve.open')}
                                    </Button>
                                )}
                                {s.can.recordResult && (
                                    <Button variant="secondary" size="sm" onClick={() => setAct('result')} id="erp-year-statement-result-open">
                                        {t('erp.yearEnd.statement.resultOpen')}
                                    </Button>
                                )}
                                {s.can.discard && (
                                    <Button variant="secondary" size="sm" onClick={() => setAct('discard')} id="erp-year-statement-discard-open">
                                        {t('erp.yearEnd.discard.open')}
                                    </Button>
                                )}
                            </div>
                        )}
                        <OfficialFiles
                            files={s.files}
                            // One approved statement gives one file: saving it again is the kept one's own button.
                            choices={s.can.writeFile && s.files.length === 0 ? [{ key: 'SPR73_6', label: t('erp.yearEnd.statement.writeFile'), path: `${statementPath(s.id)}/file`, body: {} }] : []}
                            program="NAP"
                            onWritten={reread}
                        />
                        <section className="space-y-compact" aria-labelledby="erp-year-statement-people-heading">
                            <Heading level={3} id="erp-year-statement-people-heading">
                                {t('erp.yearEnd.statement.people')}
                            </Heading>
                            <ul className="divide-y divide-border-subtle text-sm" id="erp-year-statement-people">
                                {s.people.map((p) => (
                                    <li key={`${p.employeeId}-${p.code}`} className="space-y-tight py-2">
                                        <span className="block break-words font-medium text-content-default">{p.name}</span>
                                        <span className="block text-content-muted">{t(`erp.yearEnd.statement.code.${p.code}`)}</span>
                                        {p.code !== 8 && (
                                            <span className="block text-content-muted">
                                                {t('erp.yearEnd.incomes.amounts', { income: amount(p.incomeMinor), contributions: amount(p.contributionsMinor), tax: amount(p.taxMinor) })}
                                                {p.differenceMinor !== null && ` ${t('erp.yearEnd.statement.difference', { difference: t(`erp.yearEnd.difference.${differenceKey(p.differenceMinor)}`, { amount: amount(Math.abs(p.differenceMinor)) }) })}`}
                                            </span>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </section>
                    </div>
                )}
            </Sheet.Body>
        </Sheet>
    );
}

function StatementBody({ s }: { s: YearStatementView }) {
    const { t, amount } = usePayrollWords();
    return (
        <Facts
            items={Object.entries(s.totals).map(([key, minor]) => ({ label: t(`erp.yearEnd.statement.total.${key}`), value: amount(minor), id: `erp-year-statement-${key}` }))}
        />
    );
}

function ApproveStatementModal({ s, ...dialog }: YearStepProps & { s: YearStatementView }) {
    const { t } = usePayrollWords();
    const send = useHrSend();
    const [accepted, setAccepted] = useState<readonly string[]>([]);
    return (
        <HrDialog
            {...dialog}
            id="erp-year-statement-approve"
            title={t('erp.yearEnd.statement.approveTitle', { year: s.taxYear })}
            description={t('erp.yearEnd.statement.approveDesc', { people: s.peopleCount })}
            submitLabel={t('erp.yearEnd.statement.approveSubmit')}
            size="lg"
            blocked={!s.can.approve}
            version={s.version}
            send={(expectedVersion) => {
                if (s.warningCodes.some((c) => !accepted.includes(c))) return t('erp.yearEnd.approve.warningsMissing');
                return send(`${statementPath(s.id)}/approve`, { expectedVersion, contentHash: s.contentHash, acceptedWarnings: s.warningCodes });
            }}
        >
            <StatementBody s={s} />
            <AcceptWarnings codes={s.warningCodes} prefix="statement.warning" accepted={accepted} onChange={setAccepted} />
        </HrDialog>
    );
}

/** НАП's answer to the whole file. */
function ResultModal({ s, today, ...dialog }: YearStepProps & { s: YearStatementView; today: string }) {
    const { t } = usePayrollWords();
    const send = useHrSend();
    const [result, setResult] = useState('');
    const [resultOn, setResultOn] = useState(today);
    const [reference, setReference] = useState('');
    return (
        <HrDialog
            {...dialog}
            id="erp-year-statement-result"
            title={t('erp.yearEnd.statement.resultTitle')}
            description={t('erp.yearEnd.statement.resultDesc')}
            submitLabel={t('erp.yearEnd.statement.resultSubmit')}
            blocked={!s.can.recordResult}
            version={s.version}
            send={(expectedVersion) => {
                if (!result) return t('erp.yearEnd.statement.resultMissing');
                if (!resultOn) return t('erp.yearEnd.money.dayMissing');
                if (!reference.trim()) return t('erp.yearEnd.statement.referenceMissing');
                return send(`${statementPath(s.id)}/result`, { expectedVersion, result, reference: reference.trim(), resultOn });
            }}
        >
            <ChoiceField id="erp-year-statement-result-what" label={t('erp.yearEnd.statement.resultWhat')} options={(['ACCEPTED', 'REFUSED'] as const).map((value) => ({ value, label: t(`erp.yearEnd.statement.result.${value}`) }))} value={result} onChange={setResult} />
            <DayField id="erp-year-statement-result-day" label={t('erp.yearEnd.statement.resultDay')} value={resultOn} onChange={setResultOn} required />
            <FormField label={t('erp.yearEnd.statement.reference')} description={t('erp.yearEnd.statement.referenceHint')} required>
                <Input id="erp-year-statement-result-reference" value={reference} maxLength={200} autoComplete="off" onChange={(e) => setReference(e.target.value)} />
            </FormField>
        </HrDialog>
    );
}
