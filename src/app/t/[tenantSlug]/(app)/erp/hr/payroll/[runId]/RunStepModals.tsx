'use client';

/** The steps of a pay run other than its approval: hand over, discard, book (Inflect Business P23). */
import { useState } from 'react';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Textarea } from '@/components/ui/textarea';
import type { PayRunView } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { HrDialog } from '../../HrDialog';
import { useHrSend, useHrT } from '../../use-hr-ui';
import { DISCARD_CODES, payRunPath } from '../payroll-ui';
import { TotalsRows } from '../PayslipBody';
import { LeftOutList } from './LeftOutList';

export interface RunStepProps {
    run: PayRunView;
    onDone: (body: unknown) => void;
    onReread: () => void;
    onClose: () => void;
}

export function SubmitModal({ run, ...dialog }: RunStepProps) {
    const t = useHrT();
    const send = useHrSend();
    return (
        <HrDialog
            {...dialog}
            id="erp-payroll-submit"
            title={t('erp.payroll.submit.title')}
            description={t('erp.payroll.submit.desc')}
            submitLabel={t('erp.payroll.submit.submit')}
            blocked={!run.can.submit}
            version={run.version}
            send={(expectedVersion) => send(`${payRunPath(run.id)}/submit`, { expectedVersion })}
        >
            <TotalsRows totals={run.totals} signed={run.runKind === 'DELTA'} />
            <LeftOutList run={run} id="erp-payroll-submit-left-out" />
        </HrDialog>
    );
}

export function DiscardModal({ run, ...dialog }: RunStepProps) {
    const t = useHrT();
    const send = useHrSend();
    const [code, setCode] = useState<string | null>(null);
    const [note, setNote] = useState('');
    const options = DISCARD_CODES.map((value) => ({ value, label: t(`erp.payroll.discard.code.${value}`) }));
    return (
        <HrDialog
            {...dialog}
            id="erp-payroll-discard"
            title={t('erp.payroll.discard.title')}
            description={t('erp.payroll.discard.desc')}
            submitLabel={t('erp.payroll.discard.submit')}
            destructive
            blocked={!run.can.discard}
            version={run.version}
            send={(expectedVersion) => {
                if (!code) return t('erp.payroll.discard.codeMissing');
                if (code === 'OTHER' && !note.trim()) return t('erp.payroll.discard.noteMissing');
                return send(`${payRunPath(run.id)}/discard`, { expectedVersion, discardCode: code, ...(note.trim() ? { note: note.trim() } : {}) });
            }}
        >
            <FormField label={t('erp.payroll.discard.codeLabel')} required>
                <Combobox
                    id="erp-payroll-discard-code"
                    hideSearch
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    options={options}
                    selected={options.find((o) => o.value === code) ?? null}
                    setSelected={(option) => setCode(option?.value ?? null)}
                    placeholder={t('erp.payroll.discard.codePlaceholder')}
                    caret
                />
            </FormField>
            <FormField label={t('erp.payroll.run.note')} required={code === 'OTHER'}>
                <Textarea id="erp-payroll-discard-note" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
            </FormField>
        </HrDialog>
    );
}

export function PostModal({ run, ...dialog }: RunStepProps) {
    const t = useHrT();
    const send = useHrSend();
    return (
        <HrDialog
            {...dialog}
            id="erp-payroll-post"
            title={t('erp.payroll.post.title')}
            description={t('erp.payroll.post.desc')}
            submitLabel={t('erp.payroll.post.submit')}
            blocked={!run.can.post}
            version={run.version}
            send={() => send(`${payRunPath(run.id)}/posting`, {})}
        >
            <TotalsRows totals={run.totals} signed={run.runKind === 'DELTA'} />
            <InlineNotice variant="info">{t('erp.payroll.post.secondPerson')}</InlineNotice>
        </HrDialog>
    );
}
