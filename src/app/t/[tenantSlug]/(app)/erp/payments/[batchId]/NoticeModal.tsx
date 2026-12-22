'use client';

/**
 * What the bank says about one payment, recorded by a person (Inflect
 * Business P21.4): accepted or rejected, the bank's reason, when it said so
 * and where that is written down. It never says a payment settled; only the
 * bank statement does. The command id is kept while the same thing is sent
 * again, so a lost answer sent again records it once.
 */
import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, startOfUtcDay, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { paymentCommandFor, paymentNoticesPath, type PaymentBatchLineWire, type SentCommand } from '@/lib/erp/payment-ui';
import { ERP_LINE_REJECT_CODES } from '@/lib/erp/payments';
import { StepDialog, useBatchStep, type StaleReason } from './StepDialog';

const EVIDENCE_MAX = 200;
const EVIDENCE_MIN = 3;
/** The bank cannot have said it later than now. */
const isLater = (at: Date) => at.getTime() > Date.now();
const pad = (n: number) => String(n).padStart(2, '0');

export function NoticeModal({
    line,
    onClose,
    onDone,
    onStale,
}: {
    line: Pick<PaymentBatchLineWire, 'id' | 'version'>;
    onClose: () => void;
    onDone: (outcome: string) => void;
    onStale: (why: StaleReason) => void;
}) {
    const t = useTranslations('modules');
    const step = useBatchStep(onStale);
    const sent = useRef<SentCommand | null>(null);
    const [form, setForm] = useState(() => {
        const now = new Date();
        return { state: '', code: '', day: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, time: `${pad(now.getHours())}:${pad(now.getMinutes())}`, evidenceRef: '' };
    });
    const change = (patch: Partial<typeof form>) => {
        setForm((current) => ({ ...current, ...patch }));
        step.setError(null);
    };
    const states = (['ACCEPTED', 'REJECTED'] as const).map((s) => ({ value: s as string, label: t(`erp.payments.notice.said.${s}`) }));
    const codes = ERP_LINE_REJECT_CODES.map((c) => ({ value: c as string, label: t(`erp.payments.stateCode.${c}`) }));

    function submit() {
        const at = new Date(`${form.day}T${form.time}:00`);
        const evidenceRef = form.evidenceRef.trim();
        const missing = !form.state ? 'state' : form.state === 'REJECTED' && !form.code ? 'code' : Number.isNaN(at.getTime()) ? 'at' : isLater(at) ? 'future' : evidenceRef.length < EVIDENCE_MIN ? 'evidence' : null;
        if (missing) {
            step.setError(t(`erp.payments.notice.need.${missing}`));
            return;
        }
        const body = { expectedVersion: line.version, state: form.state, ...(form.state === 'REJECTED' ? { code: form.code } : {}), at: at.toISOString(), evidenceRef };
        sent.current = paymentCommandFor(sent.current, 'erp-payment-notice', body);
        void step.send<{ outcome: string }>(
            paymentNoticesPath(line.id),
            { ...body, commandId: sent.current.id },
            (answer) => onDone(answer.outcome),
            (refusal) => (refusal.status === 0 ? t('erp.payments.notice.lostAnswer') : null),
        );
    }

    return (
        <StepDialog
            title={t('erp.payments.notice.title')}
            description={t('erp.payments.notice.desc')}
            confirm={t('erp.payments.notice.confirm')}
            confirmId="erp-payment-notice-confirm"
            step={step}
            onClose={onClose}
            onConfirm={submit}
        >
            <FormField label={t('erp.payments.notice.state')} required>
                <Combobox
                    hideSearch
                    id="erp-payment-notice-state"
                    options={states}
                    selected={states.find((o) => o.value === form.state) ?? null}
                    setSelected={(o) => change({ state: o?.value ?? '', code: '' })}
                    placeholder={t('erp.payments.notice.statePlaceholder')}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    caret
                />
            </FormField>
            {form.state === 'REJECTED' && (
                <FormField label={t('erp.payments.notice.code')} required>
                    <Combobox
                        hideSearch
                        id="erp-payment-notice-code"
                        options={codes}
                        selected={codes.find((o) => o.value === form.code) ?? null}
                        setSelected={(o) => change({ code: o?.value ?? '' })}
                        placeholder={t('erp.payments.reasonPlaceholder')}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
            )}
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <FormField label={t('erp.payments.notice.day')} required>
                    <DatePicker
                        id="erp-payment-notice-day"
                        className="w-full"
                        align="start"
                        value={parseYMD(form.day)}
                        onChange={(next) => change({ day: toYMD(next) ?? '' })}
                        disabledDays={{ after: startOfUtcDay(new Date()) }}
                    />
                </FormField>
                <FormField label={t('erp.payments.notice.time')} required>
                    <Input id="erp-payment-notice-time" type="time" value={form.time} onChange={(e) => change({ time: e.target.value })} />
                </FormField>
            </div>
            <FormField label={t('erp.payments.notice.evidence')} description={t('erp.payments.notice.evidenceDesc')} required>
                <Input id="erp-payment-notice-evidence" value={form.evidenceRef} onChange={(e) => change({ evidenceRef: e.target.value })} maxLength={EVIDENCE_MAX} />
            </FormField>
        </StepDialog>
    );
}
