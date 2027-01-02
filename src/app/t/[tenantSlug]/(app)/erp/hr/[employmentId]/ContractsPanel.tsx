'use client';

/** Every version of the contract, the latest first, none of them ever rewritten (Inflect Business P22.1). */
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { ContractVersionView, EmploymentDetail, RegisterTerms } from '@/lib/erp/hr/wire';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Facts, type Fact } from '../Facts';
import { hoursOfMinutes, timeOfMinute } from '../hr-ui';
import { useHrT, type HrTranslate } from '../use-hr-ui';

/** The register's codes, each only once it is recorded. */
export function registerCodeFacts(t: HrTranslate, c: RegisterTerms): Fact[] {
    return [
        ...(c.registerBasis ? [{ label: t('erp.registerFile.terms.basis'), value: `${c.registerBasis} · ${t(`erp.registerFile.basis.b${c.registerBasis}`)}` }] : []),
        ...(c.activityCode ? [{ label: t('erp.official.field.activityCode'), value: c.activityCode }] : []),
        ...(c.workplaceCode ? [{ label: t('erp.official.field.workplaceCode'), value: c.workplaceCode }] : []),
        ...(c.hoursBasis ? [{ label: t('erp.official.field.hoursBasis'), value: t(`erp.registerFile.hoursBasis.${c.hoursBasis}`) }] : []),
    ];
}

export function contractFacts(t: HrTranslate, c: ContractVersionView) {
    return [
        { label: t('erp.hr.field.positionTitle'), value: c.positionTitle },
        { label: t('erp.hr.field.occupationCode'), value: c.occupationCode },
        {
            label: t('erp.hr.field.contractBasis'),
            value: c.termEndsOn ? t('erp.hr.contract.basisUntil', { basis: t(`erp.hr.basis.${c.contractBasis}`), day: formatDate(c.termEndsOn) }) : t(`erp.hr.basis.${c.contractBasis}`),
        },
        { label: t('erp.hr.field.workDays'), value: c.workDays.map((d) => t(`erp.hr.weekDay.day${d}`)).join(', ') },
        {
            label: t('erp.hr.contract.workingTime'),
            value: t('erp.hr.contract.workingTimeValue', { hours: hoursOfMinutes(c.dailyMinutes), start: timeOfMinute(c.startMinute), rest: c.breakMinutes }),
        },
        { label: t('erp.hr.field.annualLeaveDays'), value: c.annualLeaveDays },
        ...registerCodeFacts(t, c),
    ];
}

export function ContractsPanel({ detail, onCorrect }: { detail: EmploymentDetail; onCorrect: (version: ContractVersionView) => void }) {
    const t = useHrT();
    const versions = [...detail.contracts].sort((a, b) => b.revision - a.revision);
    return (
        <ul className="space-y-default" id="erp-hr-contracts">
            {versions.map((c) => (
                <li key={c.id} className={cn(cardVariants(), 'space-y-default')} id={`erp-hr-contract-${c.revision}`}>
                    <div className="flex flex-wrap items-center gap-tight">
                        <Heading level={3}>{t('erp.hr.contract.version', { revision: c.revision })}</Heading>
                        <StatusBadge variant="neutral" size="sm">
                            {c.correctsRevision === null ? t(`erp.hr.changeKind.${c.changeKind}`) : t('erp.hr.contract.corrects', { revision: c.correctsRevision })}
                        </StatusBadge>
                        {c.inForce && (
                            <StatusBadge variant="success" size="sm">
                                {t('erp.hr.contract.inForce')}
                            </StatusBadge>
                        )}
                        {c.corrected && (
                            <StatusBadge variant="warning" size="sm">
                                {t('erp.hr.contract.corrected')}
                            </StatusBadge>
                        )}
                        {detail.can.correct && !c.corrected && (
                            <Button variant="secondary" size="sm" className="ml-auto" onClick={() => onCorrect(c)} id={`erp-hr-correct-${c.revision}`}>
                                {t('erp.hr.contract.correct')}
                            </Button>
                        )}
                    </div>
                    <Facts
                        items={[
                            { label: t('erp.hr.field.signedOn'), value: formatDate(c.signedOn) },
                            { label: t('erp.hr.field.effectiveFrom'), value: formatDate(c.effectiveFrom) },
                            ...contractFacts(t, c),
                        ]}
                    />
                </li>
            ))}
        </ul>
    );
}
