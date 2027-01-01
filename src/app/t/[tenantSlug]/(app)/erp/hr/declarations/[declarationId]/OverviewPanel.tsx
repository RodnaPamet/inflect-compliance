'use client';

/**
 * What a declaration is, what stands in its way and who did what (Inflect
 * Business P24). A declaration is written once: mending what stopped it is
 * followed by putting it aside and preparing the month again, and the panel
 * says so where the points are listed.
 */
import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import type { DeclarationDetail, PersonRef } from '@/app-layer/usecases/erp/hr/declarations/views';
import { declarationRulesOf, possiblyUntil } from '@/lib/erp/declarations/deadlines';
import { dueStateOf, employerDetailPath, FINDING_FIX, groupFindings } from '@/lib/erp/declarations/declarations-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { DeadlineCell } from '../../DeadlineCell';
import { Facts, type Fact } from '../../Facts';
import { monthInText, PAYROLL_PATH } from '../../payroll/payroll-ui';
import { EmployerModal, type EmployerDetail } from '../EmployerModal';
import { useDeclarationWords } from '../use-declarations';
import { NamePartsModal } from './NamePartsModal';

export function OverviewPanel({ d, today, monthHref }: { d: DeclarationDetail; today: string; monthHref: string }) {
    const { t } = useDeclarationWords();
    const tenantHref = useTenantHref();
    const [saved, setSaved] = useState(false);
    const blockers = groupFindings(d.findings, 'BLOCKER');
    const warnings = groupFindings(d.findings, 'WARNING');
    const unknown = t('erp.payroll.common.unknownPerson');
    const byAt = (name: string | null, at: string | null) => (at ? t('erp.payroll.run.byAt', { name: name ?? unknown, at: formatDateTime(at) }) : (name ?? unknown));
    const later = d.settledAt ? null : possiblyUntil(d.dueOn);
    const facts: Fact[] = [
        { label: t('erp.declarations.what'), value: t(`erp.declarations.kindLong.${d.declarationKind}`) },
        { label: t('erp.declarations.col.month'), value: monthInText(d.periodLabel) },
        { label: t('erp.declarations.col.due'), value: <DeadlineCell dueOn={d.dueOn} state={dueStateOf(d, today)} /> },
        ...(d.declarationKind === 'CONTRIBUTIONS' ? [{ label: t('erp.declarations.records.title'), value: String(d.recordCount) }] : []),
        { label: t('erp.declarations.columns.title'), value: String(d.columnCount) },
        ...(d.increaseBasis ? [{ label: t('erp.declarations.prepare.basis'), value: t(`erp.declarations.prepare.basisOption.${d.increaseBasis}`) }] : []),
        ...(d.permissionReference ? [{ label: t('erp.declarations.prepare.permission'), value: d.permissionReference }] : []),
    ];
    const history: Fact[] = [
        { label: t('erp.payroll.run.prepared'), value: byAt(d.preparedBy, d.preparedAt) },
        ...(d.submittedBy || d.status === 'PENDING_APPROVAL' ? [{ label: t('erp.payroll.run.submitted'), value: byAt(d.submittedBy, null) }] : []),
        ...(d.decidedAt ? [{ label: t(d.status === 'DISCARDED' ? 'erp.declarations.discard.done' : 'erp.payroll.run.approved'), value: byAt(d.decidedBy, d.decidedAt) }] : []),
        ...(d.settledAt ? [{ label: t('erp.declarations.answerAt'), value: formatDateTime(d.settledAt) }] : []),
        { label: t('erp.declarations.rules'), value: declarationRulesOf(d.periodLabel).review === 'NOT_REVIEWED' ? t('erp.declarations.rulesNotReviewed', { code: d.rulesCode }) : d.rulesCode },
    ];
    return (
        <div className="space-y-default" id="erp-declaration-overview">
            {d.status === 'DISCARDED' && (
                <InlineNotice variant="info" id="erp-declaration-discarded" title={t('erp.declarations.discard.discardedTitle')}>
                    {d.discardCode ? t(`erp.declarations.discard.code.${d.discardCode}`) : null}
                </InlineNotice>
            )}
            {later && d.status !== 'DISCARDED' && (
                <InlineNotice variant="info" id="erp-declaration-day-off" title={t('erp.payroll.dayOff.title', { day: formatDate(d.dueOn) })}>
                    {t('erp.payroll.dayOff.body', { day: formatDate(d.dueOn), later: formatDate(later) })}
                </InlineNotice>
            )}
            {blockers.length > 0 && d.status !== 'DISCARDED' && (
                <InlineNotice variant="error" id="erp-declaration-blockers" title={t('erp.declarations.blockersTitle')}>
                    <FindingList groups={blockers} d={d} onSaved={() => setSaved(true)} />
                    <p className="mt-2">{t(d.can.discard ? 'erp.declarations.blockersNext' : 'erp.declarations.blockersAsk')}</p>
                </InlineNotice>
            )}
            {saved && (
                <InlineNotice variant="success" id="erp-declaration-mended">
                    {t('erp.declarations.mended')}
                </InlineNotice>
            )}
            {warnings.length > 0 && d.status !== 'DISCARDED' && (
                <InlineNotice variant="warning" id="erp-declaration-warnings" title={t(d.status === 'APPROVED' ? 'erp.declarations.warningsNoted' : 'erp.declarations.warningsTitle')}>
                    <FindingList groups={warnings} d={d} onSaved={() => setSaved(true)} />
                </InlineNotice>
            )}
            <Card className="space-y-default">
                <Facts items={facts} />
                <InlineNotice variant="info" id="erp-declaration-nothing-leaves" title={t('erp.declarations.nothingLeavesTitle')}>
                    {t('erp.declarations.nothingLeaves')}
                </InlineNotice>
            </Card>
            <Card className="space-y-default">
                <Heading level={2}>{t('erp.payroll.run.record')}</Heading>
                <Facts items={history} />
                <ul className="flex flex-wrap gap-x-default gap-y-tight text-sm">
                    {d.sourceRunIds.map((id, i) => (
                        <li key={id}>
                            <Link className="underline" href={tenantHref(`${PAYROLL_PATH}/${id}`)}>
                                {t('erp.declarations.sourceRun', { no: i + 1 })}
                            </Link>
                        </li>
                    ))}
                    <li>
                        <Link className="underline" href={monthHref}>
                            {t('erp.declarations.seeMonth')}
                        </Link>
                    </li>
                </ul>
            </Card>
        </div>
    );
}

/** Each point once, who it is about, and where it is mended. */
function FindingList({ groups, d, onSaved }: { groups: ReturnType<typeof groupFindings>; d: DeclarationDetail; onSaved: () => void }) {
    const { t, person } = useDeclarationWords();
    const tenantHref = useTenantHref();
    const [naming, setNaming] = useState<PersonRef | null>(null);
    const [employer, setEmployer] = useState(false);
    const mends = d.can.discard;
    const { data: detail, mutate } = useTenantSWR<EmployerDetail>(employer ? employerDetailPath(d.bookId) : null, { keepPreviousData: false });
    return (
        <>
            <ul className="space-y-compact">
                {groups.map((g) => {
                    const fix = FINDING_FIX[g.code];
                    return (
                        <li key={g.code} data-testid={`finding-${g.code}`}>
                            <p>{t(`erp.declarations.finding.${g.code}`)}</p>
                            {g.liabilities.length > 0 && <p>{g.liabilities.map((l) => t(`erp.payroll.liability.${l}`)).join(', ')}</p>}
                            {g.people.length > 0 && (
                                <ul className="mt-1 space-y-tight pl-4">
                                    {g.people.map((p) => (
                                        <li key={p.employmentId} className="flex flex-wrap items-center gap-tight">
                                            <Link className="underline" href={tenantHref(`/erp/hr/${p.employmentId}`)}>
                                                {person(p)}
                                            </Link>
                                            {fix === 'name' && mends && (
                                                <Button variant="secondary" size="xs" onClick={() => setNaming(p)} id={`erp-declaration-name-open-${p.employmentId}`}>
                                                    {t('erp.declarations.name.open')}
                                                </Button>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            )}
                            {fix === 'employer' && mends && (
                                <Button variant="secondary" size="xs" onClick={() => setEmployer(true)} id="erp-declaration-employer-open">
                                    {t('erp.declarations.employer.enter')}
                                </Button>
                            )}
                            {fix === 'runs' && (
                                <Link className="underline" href={tenantHref(`${PAYROLL_PATH}?book=${d.bookId}`)}>
                                    {t('erp.declarations.seeRuns')}
                                </Link>
                            )}
                        </li>
                    );
                })}
            </ul>
            {naming && (
                <NamePartsModal
                    who={naming}
                    onClose={() => setNaming(null)}
                    onDone={() => {
                        setNaming(null);
                        onSaved();
                    }}
                />
            )}
            {employer && detail && (
                <EmployerModal
                    detail={detail}
                    onReread={() => void mutate()}
                    onClose={() => setEmployer(false)}
                    onDone={() => {
                        setEmployer(false);
                        onSaved();
                    }}
                />
            )}
        </>
    );
}
