'use client';

/** Say what explains a difference, and by which document (Inflect Business P27.2). Written once. */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { isCloseRef } from '@/lib/erp/close/close-ui';
import { isPayrollCheck, type ParallelCheckKind } from '@/lib/erp/cutover/parallel';
import { causesFor, parallelLineName, parallelLineText, type ParallelCheckWire, type ParallelVarianceWire } from '@/lib/erp/cutover/parallel-ui';
import { Facts } from '../../_shared/RecordSheet';
import { CloseFormModal } from '../../close/CloseFormModal';
import { ChoiceField } from '../../close/fields';
import { ReferenceField } from '../ReferenceField';
import { useParallelSend } from '../use-parallel-send';

export function ExplainModal({ path, check, variance, onClose, onStale, onDone }: {
    path: string;
    check: ParallelCheckWire;
    variance: ParallelVarianceWire;
    onClose: () => void;
    onStale: () => void;
    onDone: (message: string) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const [cause, setCause] = useState('');
    const [reference, setReference] = useState('');
    const { saving, error, send } = useParallelSend(onStale);
    const missing = t(isPayrollCheck(check.checkKind as ParallelCheckKind) ? 'erp.parallel.notKept' : 'erp.parallel.notNamed');
    const shown = (amount: string | null) => (amount === null ? missing : parallelLineText(variance.lineCode, amount, locale));

    async function submit() {
        const body = { causeCode: cause, evidenceReference: reference.trim(), expectedVersion: variance.version };
        if (await send(`${path}/variances/${encodeURIComponent(variance.id)}/explain`, body)) onDone(t('erp.parallel.explain.done'));
    }

    return (
        <CloseFormModal
            id="erp-parallel-explain"
            title={t('erp.parallel.explain.title')}
            description={t('erp.parallel.explain.description')}
            confirmLabel={t('erp.parallel.differences.explain')}
            disabled={!cause || !isCloseRef(reference)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <Facts
                rows={[
                    [t('erp.parallel.differences.colLine'), parallelLineName((k, v) => t(k, v as never), variance.lineCode)],
                    [t('erp.parallel.differences.colFormer'), shown(variance.formerAmount)],
                    [t('erp.parallel.differences.colErp'), shown(variance.erpAmount)],
                    [t('erp.parallel.differences.colDifference'), shown(variance.differenceAmount)],
                ]}
            />
            <ChoiceField
                id="erp-parallel-explain-cause"
                label={t('erp.parallel.differences.colCause')}
                options={causesFor(variance).map((c) => ({ value: c, label: t(`erp.parallel.cause.${c}`) }))}
                value={cause}
                onChange={setCause}
            />
            <ReferenceField id="erp-parallel-explain-document" value={reference} onChange={setReference} />
        </CloseFormModal>
    );
}
