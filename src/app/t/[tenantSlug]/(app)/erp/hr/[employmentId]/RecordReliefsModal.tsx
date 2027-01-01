'use client';

/** The form behind a statement of tax reliefs (P29). It starts from the one in force, because a statement says everything again. */
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import type { ReliefStatementsView } from '@/app-layer/usecases/erp/hr/payroll/reliefs';
import { RELIEF_CHILDREN_MAX } from '@/lib/erp/payroll/reliefs';
import { rulesetForPeriod } from '@/lib/erp/payroll/rulesets';
import { formatMonthYear } from '@inflect/ui/lib/format-date';
import { stepMonth } from '../_time/time-ui';
import { DayField } from '../DayField';
import { HrDialog } from '../HrDialog';
import { PAYROLL_PATH } from '../payroll/payroll-ui';
import { useHrSend, useHrT } from '../use-hr-ui';
import { Choice, monthOptions, Reference, thisMonth, type DialogProps } from './PayrollDetailsModals';

/** A decision on reduced working capacity is given for up to three years, or for life. */
const CAPACITY_MONTHS = 40;

interface ChildDraft {
    readonly key: number;
    readonly bornOn: string;
    readonly disabled: boolean;
}

export function RecordReliefsModal({ view, onDone, onReread, onClose }: { view: ReliefStatementsView } & DialogProps) {
    const t = useHrT();
    const send = useHrSend();
    const latest = view.statements.find((s) => s.statementNumber === view.latestNumber);
    const months = monthOptions().filter((m) => rulesetForPeriod(m.value)?.childRelief !== undefined);
    const [from, setFrom] = useState(() => months.find((m) => m.value === thisMonth())?.value ?? months[months.length - 1]?.value ?? '');
    const [children, setChildren] = useState<ChildDraft[]>(() => (latest?.children ?? []).map((c, key) => ({ key, ...c })));
    const [nextKey, setNextKey] = useState(children.length);
    const [capacity, setCapacity] = useState(latest?.reducedCapacity != null);
    const [through, setThrough] = useState(latest?.reducedCapacity?.throughPeriod ?? '');
    const [reference, setReference] = useState('');
    const change = (key: number, over: Partial<ChildDraft>) => setChildren(children.map((c) => (c.key === key ? { ...c, ...over } : c)));
    const ends = Array.from({ length: CAPACITY_MONTHS }, (_, at) => stepMonth(from || thisMonth(), at));
    const endOptions = [...new Set([...ends, ...(through ? [through] : [])])].sort().map((value) => ({ value, label: formatMonthYear(`${value}-01`) }));
    return (
        <HrDialog
            id="erp-hr-reliefs-form"
            title={t('erp.payroll.reliefs.formTitle')}
            description={t('erp.payroll.reliefs.formDesc')}
            submitLabel={t('erp.payroll.reliefs.submit')}
            version={view.latestNumber}
            send={(expectedNumber) => {
                if (!from) return t('erp.payroll.reliefs.monthMissing');
                if (children.some((c) => !c.bornOn)) return t('erp.payroll.reliefs.birthDayMissing');
                if (capacity && through && through < from) return t('erp.payroll.component.monthsWrong');
                if (reference.trim().length < 3) return t('erp.payroll.common.referenceMissing');
                return send(`${PAYROLL_PATH}/employments/${view.employmentId}/reliefs`, {
                    effectiveFrom: from,
                    children: children.map(({ bornOn, disabled }) => ({ bornOn, disabled })),
                    reducedCapacity: capacity ? { throughPeriod: through || null } : null,
                    sourceReference: reference.trim(),
                    expectedNumber: expectedNumber ?? 0,
                });
            }}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
        >
            <Choice id="erp-hr-reliefs-from" label={t('erp.payroll.component.fromField')} options={months} value={from} onChange={setFrom} />
            <div role="group" aria-labelledby="erp-hr-reliefs-children-label" className="space-y-default" id="erp-hr-reliefs-children">
                <p className="text-sm font-medium text-content-default" id="erp-hr-reliefs-children-label">{t('erp.payroll.reliefs.children')}</p>
                <p className="text-xs text-content-muted">{t('erp.payroll.reliefs.childrenHint')}</p>
                {children.map((c, at) => (
                    <div key={c.key} className="space-y-tight">
                        <DayField id={`erp-hr-reliefs-born-${at}`} label={t('erp.payroll.reliefs.bornOn', { number: at + 1 })} value={c.bornOn} onChange={(bornOn) => change(c.key, { bornOn })} required />
                        <div className="flex flex-wrap items-center justify-between gap-tight">
                            <label className="flex cursor-pointer items-center gap-tight text-sm text-content-default">
                                <Checkbox id={`erp-hr-reliefs-disabled-${at}`} checked={c.disabled} onCheckedChange={(on) => change(c.key, { disabled: on === true })} />
                                {t('erp.payroll.reliefs.disabled')}
                            </label>
                            <Button variant="ghost" size="sm" onClick={() => setChildren(children.filter((x) => x.key !== c.key))} aria-label={t('erp.payroll.reliefs.removeAria', { number: at + 1 })}>
                                {t('erp.payroll.reliefs.remove')}
                            </Button>
                        </div>
                    </div>
                ))}
                {children.length < RELIEF_CHILDREN_MAX && (
                    <Button
                        variant="secondary"
                        size="sm"
                        icon={<Plus />}
                        id="erp-hr-reliefs-add"
                        onClick={() => {
                            setChildren([...children, { key: nextKey, bornOn: '', disabled: false }]);
                            setNextKey(nextKey + 1);
                        }}
                    >
                        {t('erp.payroll.reliefs.addChild')}
                    </Button>
                )}
            </div>
            <label className="flex cursor-pointer items-center gap-tight text-sm text-content-default">
                <Checkbox id="erp-hr-reliefs-capacity" checked={capacity} onCheckedChange={(on) => setCapacity(on === true)} />
                {t('erp.payroll.reliefs.capacityField')}
            </label>
            {capacity && (
                <Choice
                    id="erp-hr-reliefs-through"
                    label={t('erp.payroll.reliefs.throughField')}
                    description={t('erp.payroll.reliefs.throughHint')}
                    options={endOptions}
                    value={through}
                    onChange={setThrough}
                    required={false}
                    placeholder={t('erp.payroll.component.toPlaceholder')}
                />
            )}
            <Reference id="erp-hr-reliefs-reference" value={reference} onChange={setReference} />
        </HrDialog>
    );
}
