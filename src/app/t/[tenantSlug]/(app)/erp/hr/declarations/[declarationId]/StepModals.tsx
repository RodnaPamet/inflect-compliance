'use client';

/** The steps of a declaration itself: hand over, approve, put aside (Inflect Business P24). None of them files anything. */
import { useState } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { DeclarationDetail } from '@/app-layer/usecases/erp/hr/declarations/views';
import { DISCARD_CODES_AT, declarationPath, groupFindings } from '@/lib/erp/declarations/declarations-ui';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ChoiceField } from '../../../tax/fields';
import { Facts } from '../../Facts';
import { HrDialog } from '../../HrDialog';
import { Acknowledge } from '../../payroll/[runId]/Acknowledge';
import { monthInText } from '../../payroll/payroll-ui';
import { useDeclarationSend, useDeclarationWords } from '../use-declarations';
import { ColumnAmounts } from './ColumnsPanel';

export interface DeclarationStepProps {
    d: DeclarationDetail;
    onDone: (body: unknown) => void;
    onReread: () => void;
    onClose: () => void;
}

/** What is about to move: how many records, and form 6 in full. */
function WhatItHolds({ d, id }: { d: DeclarationDetail; id: string }) {
    const { t } = useDeclarationWords();
    return (
        <div className="space-y-default" id={id}>
            <Facts
                items={[
                    { label: t('erp.declarations.col.month'), value: monthInText(d.periodLabel) },
                    { label: t('erp.declarations.col.due'), value: formatDate(d.dueOn) },
                    ...(d.declarationKind === 'CONTRIBUTIONS' ? [{ label: t('erp.declarations.records.title'), value: String(d.recordCount) }] : []),
                ]}
            />
            {d.columns.map((c) => (
                <ColumnAmounts key={c.id} column={c} />
            ))}
            {d.columnCount === 0 && <p className="text-sm text-content-muted">{t('erp.declarations.columns.unchanged')}</p>}
        </div>
    );
}

export function SubmitModal({ d, ...dialog }: DeclarationStepProps) {
    const { t } = useDeclarationWords();
    const send = useDeclarationSend();
    return (
        <HrDialog
            {...dialog}
            id="erp-declaration-submit"
            title={t('erp.declarations.submit.title')}
            description={t('erp.declarations.submit.desc')}
            submitLabel={t('erp.declarations.submit.submit')}
            blocked={!d.can.submit}
            version={d.version}
            send={(expectedVersion) => send(`${declarationPath(d.id)}/submit`, { expectedVersion })}
        >
            <WhatItHolds d={d} id="erp-declaration-submit-holds" />
        </HrDialog>
    );
}

export function ApproveModal({ d, ...dialog }: DeclarationStepProps) {
    const { t, person } = useDeclarationWords();
    const send = useDeclarationSend();
    const [accepted, setAccepted] = useState<readonly string[]>([]);
    const warnings = groupFindings(d.findings, 'WARNING');
    return (
        <HrDialog
            {...dialog}
            id="erp-declaration-approve"
            title={t('erp.declarations.approve.title')}
            description={t('erp.declarations.approve.desc')}
            submitLabel={t('erp.declarations.approve.submit')}
            size="lg"
            blocked={!d.can.approve}
            version={d.version}
            send={(expectedVersion) => {
                if (d.warningCodes.some((code) => !accepted.includes(code))) return t('erp.declarations.approve.warningsMissing');
                return send(`${declarationPath(d.id)}/approve`, { expectedVersion, contentHash: d.contentHash, acceptedWarnings: d.warningCodes });
            }}
        >
            <WhatItHolds d={d} id="erp-declaration-approve-holds" />
            {d.warningCodes.length > 0 && (
                <div className="space-y-compact" id="erp-declaration-approve-warnings">
                    <p className="text-sm text-content-default">{t('erp.declarations.approve.warnings')}</p>
                    {d.warningCodes.map((code) => {
                        const people = warnings.find((w) => w.code === code)?.people ?? [];
                        return (
                            <Acknowledge
                                key={code}
                                id={`erp-declaration-accept-${code}`}
                                checked={accepted.includes(code)}
                                onChange={(on) => setAccepted((now) => (on ? [...now, code] : now.filter((c) => c !== code)))}
                                label={
                                    people.length > 0
                                        ? t('erp.declarations.approve.warningWithPeople', { warning: t(`erp.declarations.finding.${code}`), people: people.map(person).join(', ') })
                                        : t(`erp.declarations.finding.${code}`)
                                }
                            />
                        );
                    })}
                </div>
            )}
        </HrDialog>
    );
}

export function DiscardModal({ d, ...dialog }: DeclarationStepProps) {
    const { t } = useDeclarationWords();
    const send = useDeclarationSend();
    const [code, setCode] = useState('');
    const mending = d.status === 'DRAFT' && d.blockerCount > 0;
    const codes = d.status === 'DISCARDED' ? [] : DISCARD_CODES_AT[d.status];
    return (
        <HrDialog
            {...dialog}
            id="erp-declaration-discard"
            title={t('erp.declarations.discard.title')}
            description={t('erp.declarations.discard.desc')}
            submitLabel={t('erp.declarations.discard.submit')}
            destructive
            blocked={!d.can.discard}
            version={d.version}
            send={(expectedVersion) => (code ? send(`${declarationPath(d.id)}/discard`, { expectedVersion, discardCode: code }) : t('erp.payroll.discard.codeMissing'))}
        >
            {mending && (
                <InlineNotice variant="info" id="erp-declaration-discard-mending">
                    {t('erp.declarations.discard.mending')}
                </InlineNotice>
            )}
            <ChoiceField
                id="erp-declaration-discard-code"
                label={t('erp.payroll.discard.codeLabel')}
                options={codes.map((value) => ({ value, label: t(`erp.declarations.discard.code.${value}`) }))}
                value={code}
                onChange={setCode}
            />
        </HrDialog>
    );
}
