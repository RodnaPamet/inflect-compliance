'use client';

/** What a sick note says, as somebody copies it from the paper, and what the employer knows of the insured service. */
import { InlineNotice } from '@/components/ui/inline-notice';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { isRefusedReason, SERVICE_STATES, type NoteDraft, type ReasonChoice, type ServiceDraft } from '@/lib/erp/benefits/benefits-ui';
import { REFUSED_SICK_REASONS, SICK_REASONS, type Continuation, type ServiceState } from '@/lib/erp/benefits/contract';
import { DayField } from '../DayField';
import { useHrT } from '../use-hr-ui';
import { Choice, TextField } from './fields';

export function RadioChoice({ id, label, options, value, onChange }: {
    id: string;
    label: string;
    options: readonly { readonly value: string; readonly label: string; readonly hint?: string }[];
    value: string;
    onChange: (value: string) => void;
}) {
    return (
        <div className="space-y-tight">
            <p id={`${id}-label`} className="text-sm font-medium text-content-emphasis">
                {label}
            </p>
            <RadioGroup className="flex flex-col gap-tight" aria-labelledby={`${id}-label`} value={value} onValueChange={onChange}>
                {options.map((o) => (
                    <label key={o.value} className="flex cursor-pointer items-start gap-tight text-sm text-content-default">
                        <RadioGroupItem value={o.value} size="sm" id={`${id}-${o.value}`} className="mt-0.5 shrink-0" />
                        <span>
                            {o.label}
                            {o.hint && <span className="block text-xs text-content-muted">{o.hint}</span>}
                        </span>
                    </label>
                ))}
            </RadioGroup>
        </div>
    );
}

export const PAIR = 'grid grid-cols-1 gap-default md:grid-cols-2';

export function SickNoteFields({ draft, set }: { draft: NoteDraft; set: (part: Partial<NoteDraft>) => void }) {
    const t = useHrT();
    return (
        <>
            <Choice
                id="benefit-doc-reason"
                label={t('erp.benefits.field.reason')}
                required
                options={[...SICK_REASONS, ...REFUSED_SICK_REASONS].map((r) => ({ value: r, label: t(`erp.benefits.reason.${r}`) }))}
                value={draft.reason}
                onChange={(v) => set({ reason: v as ReasonChoice })}
                placeholder={t('erp.benefits.choose')}
            />
            {draft.reason !== '' && isRefusedReason(draft.reason) && (
                <InlineNotice variant="warning" id="benefit-doc-reason-refused">
                    {t(`erp.benefits.refusedReason.${draft.reason}`)}
                </InlineNotice>
            )}
            <div className={PAIR}>
                <TextField id="benefit-doc-number" label={t('erp.benefits.field.number')} required value={draft.number} onChange={(number) => set({ number })} description={t('erp.benefits.hint.number')} maxLength={20} />
                <DayField id="benefit-doc-issued" label={t('erp.benefits.field.issuedOn')} required value={draft.issuedOn} onChange={(issuedOn) => set({ issuedOn })} />
                <DayField id="benefit-doc-from" label={t('erp.benefits.field.leaveFrom')} required value={draft.leaveFrom} onChange={(leaveFrom) => set({ leaveFrom })} />
                <DayField id="benefit-doc-to" label={t('erp.benefits.field.leaveTo')} required value={draft.leaveTo} onChange={(leaveTo) => set({ leaveTo })} />
            </div>
            <RadioChoice
                id="benefit-doc-continuation"
                label={t('erp.benefits.field.continuation')}
                options={(['FIRST', 'CONTINUATION'] as const).map((c) => ({ value: c, label: t(`erp.benefits.continuation.${c}`), hint: t(`erp.benefits.continuationHint.${c}`) }))}
                value={draft.continuation}
                onChange={(v) => set({ continuation: v as Continuation })}
            />
            {draft.continuation === 'CONTINUATION' && (
                <TextField id="benefit-doc-continues" label={t('erp.benefits.field.continuesNumber')} value={draft.continuesNumber} onChange={(continuesNumber) => set({ continuesNumber })} description={t('erp.benefits.hint.continuesNumber')} maxLength={20} />
            )}
            <TextField id="benefit-doc-log" label={t('erp.benefits.field.logNumber')} required value={draft.logNumber} onChange={(logNumber) => set({ logNumber })} description={t('erp.benefits.hint.logNumber')} maxLength={15} />
        </>
    );
}

/** What the employer knows of the insured service, and the paper it knows it from. */
export function ServiceFields({ draft, set }: { draft: ServiceDraft; set: (part: Partial<ServiceDraft>) => void }) {
    const t = useHrT();
    const states = SERVICE_STATES.map((s) => ({ value: s, label: t(`erp.benefits.serviceState.${s}`) }));
    const reached = (state: ServiceState | '') => state === 'MET' || state === 'NOT_MET';
    return (
        <div role="group" aria-labelledby="benefit-service-title" className="space-y-default border-t border-border-subtle pt-default">
            <div>
                <p id="benefit-service-title" className="text-sm font-medium text-content-emphasis">{t('erp.benefits.service.title')}</p>
                <p className="text-sm text-content-muted">{t('erp.benefits.service.hint')}</p>
            </div>
            <div className={PAIR}>
                <Choice id="benefit-service-six" label={t('erp.benefits.service.sixMonths')} options={states} value={draft.sixMonths} onChange={(v) => set({ sixMonths: v as ServiceState })} placeholder={t('erp.benefits.choose')} />
                {reached(draft.sixMonths) ? (
                    <DayField id="benefit-service-six-on" label={t('erp.benefits.service.reachedOn')} value={draft.sixMonthsReachedOn} onChange={(sixMonthsReachedOn) => set({ sixMonthsReachedOn })} />
                ) : (
                    <span className="hidden md:block" />
                )}
                <Choice id="benefit-service-twelve" label={t('erp.benefits.service.twelveMonths')} options={states} value={draft.twelveMonths} onChange={(v) => set({ twelveMonths: v as ServiceState })} placeholder={t('erp.benefits.choose')} />
                {reached(draft.twelveMonths) ? (
                    <DayField id="benefit-service-twelve-on" label={t('erp.benefits.service.reachedOn')} value={draft.twelveMonthsReachedOn} onChange={(twelveMonthsReachedOn) => set({ twelveMonthsReachedOn })} />
                ) : (
                    <span className="hidden md:block" />
                )}
            </div>
            <TextField id="benefit-service-evidence" label={t('erp.benefits.service.evidence')} value={draft.evidenceReference} onChange={(evidenceReference) => set({ evidenceReference })} description={t('erp.benefits.service.evidenceHint')} maxLength={500} />
        </div>
    );
}
