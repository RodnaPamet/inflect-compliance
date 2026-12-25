'use client';

/** What happened to a filing at the portal, one act at a time. Each is recorded as said, with the paper it rests on. */
import { useState } from 'react';
import type { AttemptView } from '@/app-layer/usecases/erp/hr/declarations/attempt-support';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { answersFor, attemptActs, benefitPath, codesOf, isSha256, momentOf, type AttemptAct } from '@/lib/erp/benefits/benefits-ui';
import { RECEIPT_WITHDRAWN_CODES, SIGNING_REFUSED_CODES, UNCERTAIN_CODES } from '@/lib/erp/declarations/adapters';
import { DayField } from '../../DayField';
import { HrDialog } from '../../HrDialog';
import { useCommandId, useHrSend, useHrT } from '../../use-hr-ui';
import { RadioChoice } from '../DocumentFields';
import { Choice, TextField } from '../fields';
import type { FilingDialogProps } from './AttemptOpenModals';
import { EvidenceField } from './EvidenceField';

const ACQUISITIONS = ['PORTAL', 'EMAIL_NOTICE', 'PAPER'] as const;
const CODES: Readonly<Partial<Record<AttemptAct, readonly string[]>>> = {
    SIGNING_REFUSED: SIGNING_REFUSED_CODES, UNCERTAIN: UNCERTAIN_CODES, RECEIPT_WITHDRAWN: RECEIPT_WITHDRAWN_CODES,
};

export function AttemptStepModal({ attempt: a, act, ...dialog }: FilingDialogProps & { attempt: AttemptView; act: AttemptAct }) {
    const t = useHrT();
    const send = useHrSend();
    const commandFor = useCommandId();
    const [code, setCode] = useState('');
    const [evidence, setEvidence] = useState('');
    const [incomingNumber, setIncomingNumber] = useState('');
    const [day, setDay] = useState('');
    const [time, setTime] = useState('');
    const [acquisition, setAcquisition] = useState<string>('PORTAL');
    const answers = answersFor(a.status);
    const [outcome, setOutcome] = useState<string>('');
    const [codes, setCodes] = useState('');

    const receipt = act === 'RECEIPT';
    const decision = act === 'DECISION';
    const coded = act === 'NOT_SENT' ? a.notSentCodes : (CODES[act] ?? null);
    // Before a hand-off nothing at the portal has to be shown.
    const evidenceRequired = decision || act === 'RECEIPT_WITHDRAWN' || ((act === 'NOT_SENT' || act === 'SIGNING_REFUSED') && a.status !== 'READY');
    const asksEvidence = act !== 'UNCERTAIN' && (evidenceRequired || receipt);
    const need = (key: string) => t(`erp.benefits.need.${key}`);

    function bodyOf(): { readonly need: string } | { readonly value: Readonly<Record<string, unknown>> } {
        if (coded && code === '') return { need: 'code' };
        if (receipt && incomingNumber.trim() === '') return { need: 'incomingNumber' };
        if (decision && outcome === '') return { need: 'outcome' };
        const at = receipt || decision ? momentOf(day, time) : null;
        if ((receipt || decision) && at === null) return { need: 'moment' };
        const rejection = codesOf(codes);
        if (outcome === 'REJECTED' && rejection.length === 0) return { need: 'rejectionCodes' };
        if (asksEvidence && evidence.trim() === '' && evidenceRequired) return { need: 'evidence' };
        if (evidence.trim() !== '' && !isSha256(evidence)) return { need: 'checksum' };
        const sha256 = evidence.trim().toLowerCase();
        const held = sha256 === '' ? {} : receipt || decision ? { noticeSha256: sha256 } : { evidenceSha256: sha256 };
        return {
            value: {
                step: act,
                ...(coded ? { code } : {}),
                ...(receipt ? { incomingNumber: incomingNumber.trim(), receivedAt: at } : {}),
                ...(decision ? { outcome, decidedAt: at, codes: outcome === 'REJECTED' ? rejection : [] } : {}),
                ...(receipt || decision || act === 'RECEIPT_WITHDRAWN' ? { acquisition } : {}),
                ...held,
            },
        };
    }

    return (
        <HrDialog
            {...dialog}
            id="benefit-filing-step"
            title={t(`erp.benefits.filing.act.${act}.title`)}
            description={t(`erp.benefits.filing.act.${act}.description`)}
            submitLabel={t(`erp.benefits.filing.act.${act}.submit`)}
            destructive={act === 'RECEIPT_WITHDRAWN'}
            blocked={!attemptActs(a.status).includes(act)}
            version={a.version}
            send={(expectedVersion) => {
                const body = bodyOf();
                if ('need' in body) return need(body.need);
                return send(benefitPath.attemptStep(a.id), { ...body.value, expectedVersion, commandId: commandFor(body.value) });
            }}
        >
            {coded && (
                <Choice
                    id="benefit-filing-code"
                    label={t('erp.benefits.filing.codeLabel')}
                    required
                    options={coded.map((c) => ({ value: c, label: t(`erp.benefits.filing.code.${c}`) }))}
                    value={code}
                    onChange={setCode}
                    placeholder={t('erp.benefits.choose')}
                />
            )}
            {receipt && <TextField id="benefit-filing-number" label={t('erp.benefits.filing.incomingNumber')} required value={incomingNumber} onChange={setIncomingNumber} description={t('erp.benefits.filing.incomingNumberHint')} maxLength={100} />}
            {decision && (
                <RadioChoice
                    id="benefit-filing-outcome"
                    label={t('erp.benefits.filing.outcomeLabel')}
                    options={answers.map((o) => ({ value: o, label: t(`erp.benefits.filing.outcome.${o}`), hint: t(`erp.benefits.filing.outcomeHint.${o}`) }))}
                    value={outcome}
                    onChange={setOutcome}
                />
            )}
            {decision && !answers.includes('ACCEPTED') && <p className="text-sm text-content-muted">{t('erp.benefits.filing.numberFirst')}</p>}
            {outcome === 'REJECTED' && (
                <FormField label={t('erp.benefits.filing.rejectionCodes')} description={t('erp.benefits.filing.rejectionCodesHint')} required>
                    <Textarea id="benefit-filing-rejection" rows={3} value={codes} onChange={(e) => setCodes(e.target.value)} />
                </FormField>
            )}
            {(receipt || decision) && (
                <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                    <DayField id="benefit-filing-day" label={t(receipt ? 'erp.benefits.filing.receivedDay' : 'erp.benefits.filing.decidedDay')} required value={day} onChange={setDay} />
                    <FormField label={t('erp.benefits.filing.time')} required>
                        <Input id="benefit-filing-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                    </FormField>
                </div>
            )}
            {(receipt || decision || act === 'RECEIPT_WITHDRAWN') && (
                <Choice
                    id="benefit-filing-acquisition"
                    label={t('erp.benefits.filing.acquisitionLabel')}
                    options={ACQUISITIONS.map((v) => ({ value: v, label: t(`erp.benefits.filing.acquisition.${v}`) }))}
                    value={acquisition}
                    onChange={setAcquisition}
                />
            )}
            {asksEvidence && (
                <EvidenceField id="benefit-filing-evidence" label={t('erp.benefits.filing.evidence')} hint={t(`erp.benefits.filing.evidenceHint.${act}`)} required={evidenceRequired} value={evidence} onChange={setEvidence} />
            )}
        </HrDialog>
    );
}
