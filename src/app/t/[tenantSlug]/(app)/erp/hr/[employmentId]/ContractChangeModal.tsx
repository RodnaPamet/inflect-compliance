'use client';

/**
 * A new version of a contract (Inflect Business P22.1): an amendment both
 * sides signed, or a correction of a version recorded wrongly. Neither
 * rewrites a version. The pay field exists only for somebody who may read pay;
 * left empty, the pay stays as it is.
 */
import { useState } from 'react';
import type { ContractChangeInput, ContractVersionView, EmploymentDetail } from '@/lib/erp/hr/wire';
import { ContractTermsFields } from '../ContractTermsFields';
import { draftOf, EMPTY_CONTRACT, termsOf } from '../contract-draft';
import { HrDialog } from '../HrDialog';
import { employmentPath } from '../hr-ui';
import { RegisterTermsFields } from '../RegisterTermsFields';
import { useCommandId, useHrSend, useHrT } from '../use-hr-ui';

export function ContractChangeModal({
    detail,
    corrects,
    onDone,
    onReread,
    onClose,
}: {
    detail: EmploymentDetail;
    /** The version to correct; null for an amendment. */
    corrects: ContractVersionView | null;
    onDone: () => void;
    onReread: () => void;
    onClose: () => void;
}) {
    const t = useHrT();
    const send = useHrSend();
    const commandIdFor = useCommandId();
    const [draft, setDraft] = useState(() => {
        const from = corrects ?? detail.contracts.find((c) => c.inForce) ?? null;
        return from ? draftOf(from, corrects !== null) : EMPTY_CONTRACT;
    });
    const pay = detail.can.readPay ? 'optional' : 'hidden';
    const kind = corrects ? 'CORRECTION' : 'AMENDMENT';

    function submit(version: number | null) {
        const terms = termsOf(draft, pay);
        if ('problem' in terms) return t(`erp.hr.problem.${terms.problem}`);
        const change: Omit<ContractChangeInput, 'commandId'> = {
            changeKind: kind,
            ...(corrects ? { correctsVersionId: corrects.id } : {}),
            terms: terms.terms,
            expectedVersion: version ?? detail.version,
        };
        return send(`${employmentPath(detail.id)}/contracts`, { ...change, commandId: commandIdFor(change) } satisfies ContractChangeInput);
    }

    return (
        <HrDialog
            id="erp-hr-contract"
            title={corrects ? t('erp.hr.contract.correctTitle', { revision: corrects.revision }) : t('erp.hr.contract.amendTitle')}
            description={t(corrects ? 'erp.hr.contract.correctDescription' : 'erp.hr.contract.amendDescription')}
            submitLabel={t(corrects ? 'erp.hr.contract.correctSubmit' : 'erp.hr.contract.amendSubmit')}
            size="lg"
            blocked={!(corrects ? detail.can.correct : detail.can.amend)}
            version={detail.version}
            send={submit}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
        >
            <ContractTermsFields draft={draft} onChange={setDraft} pay={pay} idPrefix="erp-hr-contract" />
            <RegisterTermsFields draft={draft} onChange={setDraft} first={corrects?.changeKind === 'INITIAL'} idPrefix="erp-hr-contract" />
        </HrDialog>
    );
}
