'use client';

/**
 * Prepare a record for the register (Inflect Business P22.2, P32.2). The
 * record itself is built from what was recorded; here a person adds what only
 * НАП's file asks for. Nothing is required: an empty field is named again
 * beside the file.
 */
import { useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { REGISTER_FACT_KINDS, type RegisterFactKind } from '@/lib/erp/hr/deadlines';
import { endReasonCitation, endReasonsFor } from '@/lib/erp/hr/register-codes';
import type { EmploymentEventView } from '@/lib/erp/hr/wire';
import { DayField } from '../DayField';
import { HrDialog } from '../HrDialog';
import { detailsOf, EMPTY_DETAILS, type RegisterDetailsDraft, type ServiceDraft } from '../register-details-draft';
import { useHrSend, useHrT, type HrTranslate } from '../use-hr-ui';

const MISTAKE = 'MISTAKE';

export function PrepareRecordModal({ event, onDone, onReread, onClose }: { event: EmploymentEventView; onDone: () => void; onReread: () => void; onClose: () => void }) {
    const t = useHrT();
    const send = useHrSend();
    const [draft, setDraft] = useState(EMPTY_DETAILS);
    const set = <K extends keyof RegisterDetailsDraft>(key: K, value: RegisterDetailsDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
    const ending = event.eventKind === 'TERMINATION';
    const correcting = event.status === 'REGISTERED';
    const reasons: ComboboxOption[] = event.terminationGround
        ? endReasonsFor(event.terminationGround).map((r) => ({ value: r.code, label: `${r.code} · ${endReasonCitation(r.article) ?? t('erp.registerFile.otherReason')}` }))
        : [];
    const garnishment: ComboboxOption[] = (['NO', 'YES'] as const).map((v) => ({ value: v, label: t(`erp.registerFile.garnishment.${v}`) }));
    // Compensation is paid only when an employment has ended.
    const why: ComboboxOption[] = [MISTAKE, ...REGISTER_FACT_KINDS.filter((k) => ending || k !== 'COMPENSATION_PAID')].map((k) => ({ value: k, label: t(`erp.registerFile.because.${k}`) }));

    return (
        <HrDialog
            id="erp-hr-prepare"
            title={t(correcting ? 'erp.hr.register.prepareCorrection' : 'erp.hr.register.prepare')}
            description={t('erp.registerFile.prepare.description')}
            submitLabel={t('erp.registerFile.prepare.submit')}
            size="lg"
            blocked={!event.can.prepare}
            version={null}
            send={() => {
                const details = detailsOf(draft, event.eventKind);
                return 'problem' in details ? t(`erp.registerFile.problem.${details.problem}`) : send(`/erp/hr/events/${event.id}/submissions`, details.input);
            }}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
        >
            {event.eventKind === 'HIRE' && <p className="text-sm text-content-muted">{t('erp.registerFile.prepare.start')}</p>}
            {correcting && (
                <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                    <FormField label={t('erp.registerFile.because.label')} description={t('erp.registerFile.because.hint')}>
                        <Combobox
                            hideSearch
                            id="erp-hr-prepare-because"
                            options={why}
                            selected={why.find((o) => o.value === (draft.because || MISTAKE)) ?? null}
                            setSelected={(o) => set('because', !o || o.value === MISTAKE ? '' : (o.value as RegisterFactKind))}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    {draft.because && (
                        <DayField
                            id="erp-hr-prepare-because-on"
                            label={t(`erp.registerFile.because.day.${draft.because}`)}
                            value={draft.becauseOn}
                            onChange={(d) => set('becauseOn', d)}
                            required
                        />
                    )}
                </div>
            )}
            {ending && (
                <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                    <FormField label={t('erp.official.field.endReason')} description={t('erp.registerFile.endReasonHint')}>
                        <Combobox
                            id="erp-hr-prepare-reason"
                            options={reasons}
                            selected={reasons.find((o) => o.value === draft.reasonCode) ?? null}
                            setSelected={(o) => set('reasonCode', o?.value ?? '')}
                            placeholder={t('erp.registerFile.choose')}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <FormField label={t('erp.official.field.usedLeaveDays')}>
                        <Input id="erp-hr-prepare-leave" value={draft.usedLeaveDays} onChange={(e) => set('usedLeaveDays', e.target.value)} inputMode="numeric" maxLength={3} />
                    </FormField>
                    <ServiceFields t={t} id="erp-hr-prepare-service" label={t('erp.official.field.serviceTime')} value={draft.serviceTime} onChange={(v) => set('serviceTime', v)} />
                    <ServiceFields t={t} id="erp-hr-prepare-other" label={t('erp.registerFile.element.noexperience')} value={draft.otherTime} onChange={(v) => set('otherTime', v)} />
                    <DayField id="erp-hr-prepare-222" label={t('erp.registerFile.element.compensation222')} value={draft.compensation222On} onChange={(d) => set('compensation222On', d)} />
                    <DayField id="erp-hr-prepare-106" label={t('erp.registerFile.element.compensation106')} value={draft.compensation106On} onChange={(d) => set('compensation106On', d)} />
                </div>
            )}
            <FormField label={t('erp.registerFile.garnishment.label')} description={t('erp.registerFile.garnishment.hint')}>
                <Combobox
                    hideSearch
                    id="erp-hr-prepare-garnishment"
                    options={garnishment}
                    selected={garnishment.find((o) => o.value === draft.garnishment) ?? null}
                    setSelected={(o) => set('garnishment', (o?.value as 'YES' | 'NO' | undefined) ?? '')}
                    placeholder={t('erp.registerFile.garnishment.unsaid')}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    caret
                />
            </FormField>
            <div role="group" aria-labelledby="erp-hr-prepare-names" className="space-y-compact">
                <div className="space-y-tight">
                    <p id="erp-hr-prepare-names" className="text-sm font-medium text-content-default">{t('erp.official.field.personNames')}</p>
                    <p className="text-sm text-content-muted">{t('erp.registerFile.names.hint')}</p>
                </div>
                <div className="grid grid-cols-1 gap-default sm:grid-cols-3">
                    {(['first', 'middle', 'family'] as const).map((part) => (
                        <FormField key={part} label={t(`erp.registerFile.names.${part}`)}>
                            <Input id={`erp-hr-prepare-${part}`} value={draft[part]} onChange={(e) => set(part, e.target.value)} maxLength={200} autoComplete="off" />
                        </FormField>
                    ))}
                </div>
            </div>
            {event.submissions.length > 0 && (
                <span className="flex items-start gap-tight">
                    <Checkbox id="erp-hr-prepare-fresh" checked={draft.fresh} onCheckedChange={(on) => set('fresh', on === true)} />
                    <Label htmlFor="erp-hr-prepare-fresh" className="leading-normal">{t('erp.registerFile.prepare.fresh')}</Label>
                </span>
            )}
        </HrDialog>
    );
}

const PARTS = ['years', 'months', 'days'] as const;

function ServiceFields({ t, id, label, value, onChange }: { t: HrTranslate; id: string; label: string; value: ServiceDraft; onChange: (next: ServiceDraft) => void }) {
    return (
        <div role="group" aria-labelledby={id} className="space-y-tight">
            <p id={id} className="text-sm font-medium text-content-default">{label}</p>
            <div className="grid grid-cols-3 gap-tight">
                {PARTS.map((part) => (
                    <FormField key={part} label={t(`erp.registerFile.service.${part}`)}>
                        <Input
                            id={`${id}-${part}`}
                            value={value[part]}
                            onChange={(e) => onChange({ ...value, [part]: e.target.value })}
                            inputMode="numeric"
                            maxLength={2}
                        />
                    </FormField>
                ))}
            </div>
        </div>
    );
}
