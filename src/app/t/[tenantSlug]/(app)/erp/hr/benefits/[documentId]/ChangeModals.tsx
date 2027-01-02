'use client';

/** Record a change after the certificate, prepare its own certificate, or withdraw it. */
import { useState } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { benefitPath, changeAsks, changeDraftOf, changeOf, type ChangeDraft } from '@/lib/erp/benefits/benefits-ui';
import { CHANGE_WORDS } from '@/lib/erp/benefits/noi-words';
import type { BenefitChangeView } from '@/lib/erp/benefits/wire';
import { DayField } from '../../DayField';
import { HrDialog } from '../../HrDialog';
import { Acknowledge } from '../../payroll/[runId]/Acknowledge';
import { useCommandId, useHrSend, useHrT } from '../../use-hr-ui';
import { PAIR } from '../DocumentFields';
import { TextField } from '../fields';
import { useNoiWords } from '../use-noi-words';
import type { DocumentStepProps } from './DocumentStepModals';

export function RecordChangeModal({ document: doc, today, ...dialog }: DocumentStepProps & { today: string }) {
    const t = useHrT();
    const words = useNoiWords();
    const send = useHrSend();
    const commandFor = useCommandId();
    const [draft, setDraft] = useState<ChangeDraft>(() => changeDraftOf(doc.toReport, doc.endedFrom, today));
    const set = (part: Partial<ChangeDraft>) => setDraft((d) => ({ ...d, ...part }));
    const asks = changeAsks(doc.details, draft.kinds);
    return (
        <HrDialog
            {...dialog}
            id="benefit-change"
            size="lg"
            title={t('erp.benefits.changes.record')}
            description={t('erp.benefits.changes.recordHint')}
            submitLabel={t('erp.benefits.changes.recordSubmit')}
            blocked={!doc.can.recordChange}
            version={null}
            send={() => {
                const worked = changeOf(draft, doc.details);
                if ('need' in worked) return t(`erp.benefits.need.${worked.need}`);
                return send(benefitPath.changes(doc.id), { ...worked.value, commandId: commandFor(worked.value) });
            }}
        >
            <div role="group" aria-labelledby="benefit-change-kinds" className="space-y-tight">
                <p id="benefit-change-kinds" className="text-sm font-medium text-content-emphasis">{t('erp.benefits.changes.what')}</p>
                {asks.offered.map((kind) => (
                    <Acknowledge
                        key={kind}
                        id={`benefit-change-${kind}`}
                        label={words(CHANGE_WORDS[kind])}
                        checked={draft.kinds.includes(kind)}
                        onChange={(on) =>
                            set({
                                kinds: on ? [...draft.kinds, kind] : draft.kinds.filter((k) => k !== kind),
                                ...(on && kind === 'EMPLOYMENT_ENDED' && doc.endedFrom ? { since: doc.endedFrom } : {}),
                            })
                        }
                    />
                ))}
            </div>
            {draft.kinds.includes('EMPLOYMENT_ENDED') && doc.endedFrom === null && (
                <InlineNotice variant="warning" id="benefit-change-not-ended">
                    {t('erp.benefits.changes.notEnded')}
                </InlineNotice>
            )}
            {asks.declaration && (
                <InlineNotice variant="info" id="benefit-change-account">
                    {t('erp.benefits.changes.accountFirst')}
                </InlineNotice>
            )}
            <div className={PAIR}>
                <DayField id="benefit-change-received" label={t('erp.benefits.changes.receivedOn')} required value={draft.receivedOn} onChange={(receivedOn) => set({ receivedOn })} description={t('erp.benefits.changes.receivedHint')} />
                <TextField id="benefit-change-log" label={t('erp.benefits.changes.logNumber')} required={asks.declaration} value={draft.logNumber} onChange={(logNumber) => set({ logNumber })} description={asks.declaration ? undefined : t('erp.benefits.changes.logHint')} maxLength={15} />
                {asks.since && <DayField id="benefit-change-since" label={t('erp.benefits.changes.since')} required value={draft.since} onChange={(since) => set({ since })} description={t('erp.benefits.changes.sinceHint')} />}
                {asks.death && <DayField id="benefit-change-died" label={t('erp.benefits.changes.diedOn')} required value={draft.diedOn} onChange={(diedOn) => set({ diedOn })} />}
                {asks.paidLeave && (
                    <>
                        <DayField id="benefit-change-paid-from" label={t('erp.benefits.changes.paidFrom')} required value={draft.paidFrom} onChange={(paidFrom) => set({ paidFrom })} />
                        <DayField id="benefit-change-paid-to" label={t('erp.benefits.changes.paidTo')} required value={draft.paidTo} onChange={(paidTo) => set({ paidTo })} />
                        <TextField id="benefit-change-paid-order" label={t('erp.benefits.field.orderNumber')} required value={draft.paidOrder} onChange={(paidOrder) => set({ paidOrder })} maxLength={15} />
                        <DayField id="benefit-change-paid-ordered" label={t('erp.benefits.field.orderSignedOn')} required value={draft.paidOrderedOn} onChange={(paidOrderedOn) => set({ paidOrderedOn })} />
                    </>
                )}
            </div>
            {asks.other && <TextField id="benefit-change-other" label={t('erp.benefits.changes.other')} required value={draft.other} onChange={(other) => set({ other })} maxLength={250} />}
        </HrDialog>
    );
}

export function PrepareChangeModal({ document: doc, change, ...dialog }: DocumentStepProps & { change: BenefitChangeView }) {
    const t = useHrT();
    const send = useHrSend();
    const commandFor = useCommandId();
    return (
        <HrDialog
            {...dialog}
            id="benefit-change-prepare"
            title={t('erp.benefits.changes.prepare.title')}
            description={t('erp.benefits.changes.prepare.description')}
            submitLabel={t('erp.benefits.prepare.submit')}
            blocked={!change.can.prepare}
            version={change.version}
            send={(expectedVersion) => send(benefitPath.changeStep(doc.id, change.id, 'certificates'), { expectedVersion, commandId: commandFor({ change: change.id, expectedVersion }) })}
        >
            <p className="text-sm text-content-muted">{t('erp.benefits.prepare.after')}</p>
        </HrDialog>
    );
}

export function WithdrawChangeModal({ document: doc, change, ...dialog }: DocumentStepProps & { change: BenefitChangeView }) {
    const t = useHrT();
    const send = useHrSend();
    return (
        <HrDialog
            {...dialog}
            id="benefit-change-withdraw"
            title={t('erp.benefits.changes.withdraw.title')}
            description={t('erp.benefits.changes.withdraw.description')}
            submitLabel={t('erp.benefits.changes.withdraw.submit')}
            destructive
            blocked={!change.can.withdraw}
            version={change.version}
            send={(expectedVersion) => send(benefitPath.changeStep(doc.id, change.id, 'withdrawal'), { expectedVersion })}
        />
    );
}
