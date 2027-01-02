'use client';

/**
 * The dialogs that act on an employment as a whole, or on one of its events
 * (Inflect Business P22.1/P22.2): start, terminate, link an account, restrict,
 * close and discard; escalate and discard an event. Each names the version on
 * screen.
 */
import { useState } from 'react';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { UserCombobox } from '@/components/ui/user-combobox';
import type { EmploymentDetail, EmploymentEventView, TerminationGround, TerminationInput } from '@/lib/erp/hr/wire';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { DayField } from '../DayField';
import { HrDialog } from '../HrDialog';
import { employmentPath, TERMINATION_GROUND_VALUES } from '../hr-ui';
import { useHrSend, useHrT } from '../use-hr-ui';

interface ActProps {
    detail: EmploymentDetail;
    onDone: () => void;
    onReread: () => void;
    onClose: () => void;
}

export function StartModal({ detail, ...rest }: ActProps) {
    const t = useHrT();
    const send = useHrSend();
    const [day, setDay] = useState(detail.registeredStartOn ?? detail.scheduledStartOn);
    return (
        <HrDialog
            id="erp-hr-start"
            title={t('erp.hr.start.title')}
            description={t('erp.hr.start.description')}
            submitLabel={t('erp.hr.start.submit')}
            blocked={!detail.can.start}
            version={detail.version}
            send={(expectedVersion) =>
                day ? send(`${employmentPath(detail.id)}/start`, { actualStartOn: day, expectedVersion }) : t('erp.hr.problem.actualStartOn')
            }
            {...rest}
        >
            <DayField id="erp-hr-start-day" label={t('erp.hr.field.actualStartOn')} value={day} onChange={setDay} required />
        </HrDialog>
    );
}

export function TerminationModal({ detail, ...rest }: ActProps) {
    const t = useHrT();
    const send = useHrSend();
    const [occurredOn, setOccurredOn] = useState('');
    const [effectiveOn, setEffectiveOn] = useState('');
    const [ground, setGround] = useState<TerminationGround | null>(null);
    const grounds: ComboboxOption[] = TERMINATION_GROUND_VALUES.map((value) => ({ value, label: t(`erp.hr.ground.${value}`) }));

    function submit(version: number | null) {
        if (!occurredOn) return t('erp.hr.problem.occurredOn');
        if (!effectiveOn) return t('erp.hr.problem.effectiveOn');
        if (!ground) return t('erp.hr.problem.terminationGround');
        const input: TerminationInput = { occurredOn, effectiveOn, terminationGround: ground, expectedVersion: version ?? detail.version };
        return send(`${employmentPath(detail.id)}/termination`, input);
    }

    return (
        <HrDialog
            id="erp-hr-terminate"
            title={t('erp.hr.terminate.title')}
            description={t('erp.hr.terminate.description')}
            submitLabel={t('erp.hr.terminate.submit')}
            blocked={!detail.can.terminate}
            version={detail.version}
            send={submit}
            {...rest}
        >
            <FormField label={t('erp.hr.field.terminationGround')} required>
                <Combobox
                    hideSearch
                    id="erp-hr-terminate-ground"
                    options={grounds}
                    selected={grounds.find((o) => o.value === ground) ?? null}
                    setSelected={(o) => setGround((o?.value as TerminationGround | undefined) ?? null)}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    caret
                />
            </FormField>
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                <DayField id="erp-hr-terminate-occurred" label={t('erp.hr.field.occurredOn')} value={occurredOn} onChange={setOccurredOn} required />
                <DayField id="erp-hr-terminate-effective" label={t('erp.hr.field.effectiveOn')} value={effectiveOn} onChange={setEffectiveOn} required />
            </div>
            <p className="text-sm text-content-muted">{t('erp.hr.terminate.untouched')}</p>
        </HrDialog>
    );
}

export function AccountModal({ detail, ...rest }: ActProps) {
    const t = useHrT();
    const send = useHrSend();
    const { tenantSlug } = useTenantContext();
    const [accountUserId, setAccountUserId] = useState(detail.accountUserId);
    return (
        <HrDialog
            id="erp-hr-account"
            title={t('erp.hr.account.title')}
            description={t('erp.hr.account.hint')}
            submitLabel={t('erp.hr.account.submit')}
            blocked={!detail.can.linkAccount}
            version={detail.version}
            send={(expectedVersion) => send(`${employmentPath(detail.id)}/account`, { accountUserId, expectedVersion })}
            {...rest}
        >
            <FormField label={t('erp.hr.field.account')}>
                <UserCombobox id="erp-hr-account-user" tenantSlug={tenantSlug} selectedId={accountUserId} onChange={setAccountUserId} placeholder={t('erp.hr.common.notLinked')} matchTriggerWidth />
            </FormField>
        </HrDialog>
    );
}

/** The acts that need a yes and nothing else. */
export type ConfirmedAct = 'restrict' | 'end' | 'cancel';

const CONFIRMED = {
    restrict: { destructive: false, may: (d: EmploymentDetail) => d.can.restrict },
    end: { destructive: false, may: (d: EmploymentDetail) => d.can.end },
    cancel: { destructive: true, may: (d: EmploymentDetail) => d.can.cancel },
} as const satisfies Readonly<Record<ConfirmedAct, { destructive: boolean; may: (d: EmploymentDetail) => boolean }>>;

export function ConfirmedActModal({ detail, act, ...rest }: ActProps & { act: ConfirmedAct }) {
    const t = useHrT();
    const send = useHrSend();
    return (
        <HrDialog
            id={`erp-hr-${act}`}
            title={t(`erp.hr.${act}.title`)}
            description={t(`erp.hr.${act}.description`)}
            submitLabel={t(`erp.hr.${act}.submit`)}
            destructive={CONFIRMED[act].destructive}
            blocked={!CONFIRMED[act].may(detail)}
            version={detail.version}
            send={(expectedVersion) => send(`${employmentPath(detail.id)}/${act}`, { expectedVersion })}
            {...rest}
        />
    );
}

interface EventActProps extends Omit<ActProps, 'detail'> {
    event: EmploymentEventView;
}

export function EscalationModal({ event, ...rest }: EventActProps) {
    const t = useHrT();
    const send = useHrSend();
    const [reference, setReference] = useState('');
    return (
        <HrDialog
            id="erp-hr-escalate"
            title={t('erp.hr.escalate.title')}
            description={t('erp.hr.escalate.description')}
            submitLabel={t('erp.hr.escalate.submit')}
            blocked={!event.can.escalate}
            version={event.version}
            send={(expectedVersion) =>
                reference.trim()
                    ? send(`/erp/hr/events/${event.id}/escalation`, { escalationReference: reference.trim(), expectedVersion })
                    : t('erp.hr.problem.escalationReference')
            }
            {...rest}
        >
            <FormField label={t('erp.hr.field.escalationReference')} description={t('erp.hr.field.referenceHint')} required>
                <Input id="erp-hr-escalate-reference" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} autoComplete="off" />
            </FormField>
        </HrDialog>
    );
}

/** The labour inspectorate's prescription a late record is entered on (чл. 62, ал. 4 КТ). */
export function PrescriptionModal({ event, ...rest }: EventActProps) {
    const t = useHrT();
    const send = useHrSend();
    const [number, setNumber] = useState(event.prescriptionNumber ?? '');
    const [day, setDay] = useState(event.prescriptionOn ?? '');
    return (
        <HrDialog
            id="erp-hr-prescribe"
            title={t('erp.registerFile.prescription.title')}
            description={t('erp.registerFile.prescription.description')}
            submitLabel={t('erp.registerFile.prescription.submit')}
            blocked={!event.can.prescribe}
            version={event.version}
            send={(expectedVersion) => {
                if (!number.trim()) return t('erp.registerFile.problem.prescriptionNumber');
                if (!day) return t('erp.registerFile.problem.prescriptionOn');
                return send(`/erp/hr/events/${event.id}/prescription`, { prescriptionNumber: number.trim(), prescriptionOn: day, expectedVersion });
            }}
            {...rest}
        >
            <FormField label={t('erp.registerFile.prescription.number')} description={t('erp.hr.field.referenceHint')} required>
                <Input id="erp-hr-prescribe-number" value={number} onChange={(e) => setNumber(e.target.value)} maxLength={120} autoComplete="off" />
            </FormField>
            <DayField id="erp-hr-prescribe-day" label={t('erp.registerFile.prescription.day')} value={day} onChange={setDay} required />
        </HrDialog>
    );
}

/** An amendment's event is discarded only once the contract was corrected back, so the dialog says it. */
const DISCARD_TEXT = {
    HIRE: 'erp.hr.discardEvent.description',
    AMENDMENT: 'erp.hr.discardEvent.amendmentDescription',
    TERMINATION: 'erp.hr.discardEvent.terminationDescription',
} as const satisfies Record<EventActProps['event']['eventKind'], string>;

export function DiscardEventModal({ event, ...rest }: EventActProps) {
    const t = useHrT();
    const send = useHrSend();
    return (
        <HrDialog
            id="erp-hr-discard-event"
            title={t('erp.hr.discardEvent.title')}
            description={t(DISCARD_TEXT[event.eventKind])}
            submitLabel={t('erp.hr.discardEvent.submit')}
            destructive
            blocked={!event.can.cancel}
            version={event.version}
            send={(expectedVersion) => send(`/erp/hr/events/${event.id}/cancel`, { expectedVersion })}
            {...rest}
        />
    );
}
