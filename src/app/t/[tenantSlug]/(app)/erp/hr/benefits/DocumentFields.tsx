'use client';

/** What the paper says, as somebody copies it from the paper: a sick note, or an application for a benefit. */
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { NumberStepper } from '@/components/ui/number-stepper';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { isRefusedReason, SERVICE_STATES, type ApplicationDraft, type FormChoice, type NoteDraft, type ReasonChoice, type ServiceDraft } from '@/lib/erp/benefits/benefits-ui';
import { APPLICATION_FORMS, needsLeaveOrder, REFUSED_SICK_REASONS, SICK_REASONS, type Continuation, type ServiceState } from '@/lib/erp/benefits/contract';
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

const PAIR = 'grid grid-cols-1 gap-default md:grid-cols-2';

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
            <TextField id="benefit-doc-log" label={t('erp.benefits.field.logNumber')} required value={draft.logNumber} onChange={(logNumber) => set({ logNumber })} description={t('erp.benefits.hint.logNumber')} maxLength={60} />
        </>
    );
}

export function ApplicationFields({ draft, set }: { draft: ApplicationDraft; set: (part: Partial<ApplicationDraft>) => void }) {
    const t = useHrT();
    const orderNeeded = draft.form !== '' && draft.form !== 'OTHER' && needsLeaveOrder(draft.form);
    return (
        <>
            <Choice
                id="benefit-doc-form"
                label={t('erp.benefits.field.form')}
                required
                options={[...APPLICATION_FORMS, 'OTHER' as const].map((f) => ({ value: f, label: t(`erp.benefits.form.${f}`) }))}
                value={draft.form}
                onChange={(v) => set({ form: v as FormChoice })}
                placeholder={t('erp.benefits.choose')}
            />
            {draft.form === 'OTHER' && (
                <InlineNotice variant="warning" id="benefit-doc-form-refused">
                    {t('erp.benefits.refusedForm')}
                </InlineNotice>
            )}
            <div className={PAIR}>
                <TextField id="benefit-doc-basis" label={t('erp.benefits.field.legalBasis')} required value={draft.legalBasis} onChange={(legalBasis) => set({ legalBasis })} description={t('erp.benefits.hint.legalBasis')} maxLength={200} />
                <TextField id="benefit-doc-capacity" label={t('erp.benefits.field.capacity')} required value={draft.capacity} onChange={(capacity) => set({ capacity })} description={t('erp.benefits.hint.capacity')} maxLength={100} />
                <DayField id="benefit-doc-from" label={t('erp.benefits.field.leaveFrom')} required value={draft.leaveFrom} onChange={(leaveFrom) => set({ leaveFrom })} />
                <DayField id="benefit-doc-to" label={t('erp.benefits.field.leaveTo')} required value={draft.leaveTo} onChange={(leaveTo) => set({ leaveTo })} />
                <DayField id="benefit-doc-starts" label={t('erp.benefits.field.startsOn')} required value={draft.startsOn} onChange={(startsOn) => set({ startsOn })} description={t('erp.benefits.hint.startsOn')} />
            </div>
            <p className="text-sm text-content-muted">{t(orderNeeded || draft.form === '' ? 'erp.benefits.hint.order' : 'erp.benefits.hint.orderOptional')}</p>
            <div className={PAIR}>
                <TextField id="benefit-doc-order" label={t('erp.benefits.field.orderNumber')} required={orderNeeded} value={draft.orderNumber} onChange={(orderNumber) => set({ orderNumber })} maxLength={60} />
                <DayField id="benefit-doc-order-day" label={t('erp.benefits.field.orderSignedOn')} required={orderNeeded} value={draft.orderSignedOn} onChange={(orderSignedOn) => set({ orderSignedOn })} />
                <TextField id="benefit-doc-child" label={t('erp.benefits.field.childName')} required value={draft.childName} onChange={(childName) => set({ childName })} maxLength={200} />
                <DayField id="benefit-doc-child-born" label={t('erp.benefits.field.childBornOn')} required value={draft.childBornOn} onChange={(childBornOn) => set({ childBornOn })} />
                <TextField id="benefit-doc-child-id" label={t('erp.benefits.field.childIdentifier')} value={draft.childIdentifier} onChange={(childIdentifier) => set({ childIdentifier })} description={t('erp.benefits.hint.childIdentifier')} maxLength={10} inputMode="numeric" />
                <TextField id="benefit-doc-birth" label={t('erp.benefits.field.birthCertificate')} required value={draft.birthCertificate} onChange={(birthCertificate) => set({ birthCertificate })} description={t('erp.benefits.hint.birthCertificate')} maxLength={100} />
                <FormField label={t('erp.benefits.field.childOrder')}>
                    <NumberStepper id="benefit-doc-child-order" value={draft.childOrder} onChange={(childOrder) => set({ childOrder })} min={1} max={20} />
                </FormField>
                <FormField label={t('erp.benefits.field.bornTogether')}>
                    <NumberStepper id="benefit-doc-born-together" value={draft.bornTogether} onChange={(bornTogether) => set({ bornTogether })} min={1} max={10} />
                </FormField>
            </div>
            <TextField id="benefit-doc-log" label={t('erp.benefits.field.logNumber')} required value={draft.logNumber} onChange={(logNumber) => set({ logNumber })} description={t('erp.benefits.hint.logNumber')} maxLength={60} />
        </>
    );
}

/** What the employer knows of the insured service, and the paper it knows it from. */
export function ServiceFields({ draft, set }: { draft: ServiceDraft; set: (part: Partial<ServiceDraft>) => void }) {
    const t = useHrT();
    const states = SERVICE_STATES.map((s) => ({ value: s, label: t(`erp.benefits.serviceState.${s}`) }));
    const reached = (state: ServiceState | '') => state === 'MET' || state === 'NOT_MET';
    return (
        <fieldset className="space-y-default border-t border-border-subtle pt-default">
            <legend className="sr-only">{t('erp.benefits.service.title')}</legend>
            <div>
                <p className="text-sm font-medium text-content-emphasis">{t('erp.benefits.service.title')}</p>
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
        </fieldset>
    );
}
