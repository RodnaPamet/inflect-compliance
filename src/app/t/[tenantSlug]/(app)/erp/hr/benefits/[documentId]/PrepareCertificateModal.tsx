'use client';

/**
 * Prepares the certificate, its correction or its deletion from the records.
 * It asks only what no record says; what was said on an earlier certificate
 * stands until somebody says it anew.
 */
import { useState } from 'react';
import { Label } from '@/components/ui/label';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Textarea } from '@/components/ui/textarea';
import { benefitPath, EMPTY_STATEMENTS, statementsOf, type Say, type StatementsDraft } from '@/lib/erp/benefits/benefits-ui';
import { formatDate } from '@inflect/ui/lib/format-date';
import { DayField } from '../../DayField';
import { HrDialog } from '../../HrDialog';
import { useCommandId, useHrSend, useHrT } from '../../use-hr-ui';
import { RadioChoice } from '../DocumentFields';
import { Choice, TextField } from '../fields';
import type { DocumentStepProps } from './DocumentStepModals';

export function PrepareCertificateModal({ document: doc, today, ...dialog }: DocumentStepProps & { today: string }) {
    const t = useHrT();
    const send = useHrSend();
    const commandFor = useCommandId();
    const [draft, setDraft] = useState<StatementsDraft>(EMPTY_STATEMENTS);
    const set = (part: Partial<StatementsDraft>) => setDraft((d) => ({ ...d, ...part }));

    // A correction of what is said only on the certificate has no record of its own to go by.
    const code = doc.next.code ?? 'CORRECT';
    const deleting = code === 'DELETE';
    const late = code !== 'PRESENT' && today > doc.lastCorrectionOn;
    const asksInsured = !deleting && doc.problems.includes('INSURED_THAT_DAY_NOT_STATED');
    const asksProbation = !deleting && (doc.problems.includes('CONTRACT_TERM_NOT_STATED') || doc.warnings.includes('PROBATION_CONTRACT'));
    const needsProbation = doc.problems.includes('CONTRACT_TERM_NOT_STATED');
    const saidBefore = doc.certificates.some((c) => c.status !== 'DISCARDED');
    const says = (key: string) =>
        (saidBefore ? (['KEEP', 'YES', 'NO'] as const) : (['KEEP', 'YES'] as const)).map((v) => ({ value: v, label: t(`erp.benefits.prepare.${key}.${v === 'KEEP' && saidBefore ? 'KEEP_BEFORE' : v}`) }));
    const note = doc.documentKind === 'SICK_NOTE';

    return (
        <HrDialog
            {...dialog}
            id="benefit-prepare"
            size="lg"
            title={t(`erp.benefits.prepare.title.${code}`)}
            description={t(`erp.benefits.prepare.description.${code}`)}
            submitLabel={t('erp.benefits.prepare.submit')}
            blocked={!doc.can.prepare && !doc.can.restate}
            version={doc.version}
            send={(expectedVersion) => {
                const worked = statementsOf(draft, { insured: asksInsured, probation: needsProbation, instruction: late });
                if ('need' in worked) return t(`erp.benefits.need.${worked.need}`);
                return send(benefitPath.documentStep(doc.id, 'certificates'), { expectedVersion, ...worked.value, commandId: commandFor(worked.value) });
            }}
        >
            {late && (
                <>
                    <InlineNotice variant="warning" id="benefit-prepare-late" title={t('erp.benefits.prepare.lateTitle')}>
                        {t('erp.benefits.prepare.late', { date: formatDate(doc.lastCorrectionOn) })}
                    </InlineNotice>
                    <TextField id="benefit-prepare-instruction" label={t('erp.benefits.prepare.instruction')} required value={draft.instructionReference} onChange={(instructionReference) => set({ instructionReference })} description={t('erp.benefits.prepare.instructionHint')} />
                </>
            )}
            {asksInsured && (
                <RadioChoice
                    id="benefit-prepare-insured"
                    label={t('erp.benefits.prepare.insured.label')}
                    options={(['YES', 'NO'] as const).map((v) => ({ value: v, label: t(`erp.benefits.prepare.insured.${v}`) }))}
                    value={draft.insuredThatDay}
                    onChange={(v) => set({ insuredThatDay: v as 'YES' | 'NO' })}
                />
            )}
            {asksProbation && (
                <RadioChoice
                    id="benefit-prepare-probation"
                    label={t('erp.benefits.prepare.probation.label')}
                    options={(['OPEN_ENDED', 'FIXED_TERM'] as const).map((v) => ({ value: v, label: t(`erp.benefits.prepare.probation.${v}`) }))}
                    value={draft.probationIs}
                    onChange={(v) => set({ probationIs: v as 'OPEN_ENDED' | 'FIXED_TERM' })}
                />
            )}
            {!deleting && (
                <>
                    {note && (
                        <Choice
                            id="benefit-prepare-count"
                            label={t('erp.benefits.prepare.countIn.label')}
                            options={(['DAYS', 'HOURS'] as const).map((v) => ({ value: v, label: t(`erp.benefits.prepare.countIn.${v}`) }))}
                            value={draft.countIn || (saidBefore ? '' : 'DAYS')}
                            onChange={(v) => set({ countIn: v as 'DAYS' | 'HOURS' })}
                            placeholder={t('erp.benefits.prepare.countIn.asBefore')}
                            description={t('erp.benefits.prepare.countIn.hint')}
                        />
                    )}
                    <Choice id="benefit-prepare-interrupted" label={t('erp.benefits.prepare.interrupted.label')} options={says('interrupted')} value={draft.interrupted} onChange={(v) => set({ interrupted: v as Say })} />
                    {draft.interrupted === 'YES' && (
                        <DayField id="benefit-prepare-interrupted-from" label={t('erp.benefits.prepare.interrupted.from')} required value={draft.interruptedFrom} onChange={(interruptedFrom) => set({ interruptedFrom })} />
                    )}
                    {note && <Choice id="benefit-prepare-paid" label={t('erp.benefits.prepare.paid.label')} options={says('paid')} value={draft.paid} onChange={(v) => set({ paid: v as Say })} />}
                    {note && draft.paid === 'YES' && (
                        <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                            <DayField id="benefit-prepare-paid-from" label={t('erp.benefits.field.leaveFrom')} required value={draft.paidFrom} onChange={(paidFrom) => set({ paidFrom })} />
                            <DayField id="benefit-prepare-paid-to" label={t('erp.benefits.field.leaveTo')} required value={draft.paidTo} onChange={(paidTo) => set({ paidTo })} />
                            <TextField id="benefit-prepare-paid-order" label={t('erp.benefits.field.orderNumber')} required value={draft.paidOrder} onChange={(paidOrder) => set({ paidOrder })} maxLength={60} />
                            <DayField id="benefit-prepare-paid-ordered" label={t('erp.benefits.field.orderSignedOn')} required value={draft.paidOrderedOn} onChange={(paidOrderedOn) => set({ paidOrderedOn })} />
                        </div>
                    )}
                    <div className="space-y-tight">
                        <Label htmlFor="benefit-prepare-other">{t('erp.benefits.prepare.other')}</Label>
                        <Textarea id="benefit-prepare-other" rows={3} maxLength={1000} value={draft.other} onChange={(e) => set({ other: e.target.value })} />
                        <p className="text-xs text-content-muted">{t(saidBefore ? 'erp.benefits.prepare.otherBefore' : 'erp.benefits.prepare.otherHint')}</p>
                    </div>
                </>
            )}
            <p className="text-sm text-content-muted">{t('erp.benefits.prepare.after')}</p>
        </HrDialog>
    );
}
