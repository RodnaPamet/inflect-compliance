'use client';

/**
 * Records that somebody signed these statements outside Inflect (Inflect
 * Business P18.3): who signed as what, when, and where the signed paper is
 * kept. It names the exact statements on screen by their checksum, so a
 * signature never lands on another revision. It is a record, not a
 * qualified electronic signature.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { SIGNER_ROLES } from '@/lib/erp/statements/profile';
import { statementCodeKey, statementSetPath, statementSha, type SignersWire, type StatementSetWire } from '@/lib/erp/statements/statements-ui';
import { ChoiceField, DayField, isPaper, NO_PAPER, PaperFields } from '../fields';
import { StatementFormModal } from '../StatementFormModal';
import { useStatementSend } from '../use-statement-send';
import { sofiaDayOf } from './set-ui';

export function SignatureModal({
    set,
    signers,
    today,
    onClose,
    onDone,
    onStale,
    onReread,
}: {
    set: StatementSetWire;
    signers: SignersWire;
    today: string;
    onClose: () => void;
    onDone: (message: string) => void;
    onStale: () => void;
    onReread: () => void;
}) {
    const t = useTranslations('modules.erp.financialStatements');
    const waiting = signers.signers.filter((s) => !s.signature).map((s) => s.signerRole);
    const [role, setRole] = useState<string>(waiting.length === 1 ? waiting[0] : '');
    const [signedOn, setSignedOn] = useState('');
    const [paper, setPaper] = useState(NO_PAPER);
    const { saving, error, send } = useStatementSend({ onStale, onReread });
    const confirm = async () => {
        const answer = await send(`${statementSetPath(set.bookId, set.id)}/signatures`, {
            signerRole: role,
            contentHash: signers.contentHash,
            signedOn,
            evidenceReference: paper.ref.trim(),
            evidenceSha256: statementSha(paper.sha),
        });
        if (answer) onDone(t('sign.done'));
    };
    return (
        <StatementFormModal
            id="erp-statement-sign"
            title={t('sign.title')}
            description={t('sign.description')}
            confirmLabel={t('sign.confirm')}
            disabled={!role || !signedOn || !isPaper(paper)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={confirm}
        >
            <ChoiceField
                id="erp-statement-sign-role"
                label={t('sign.role')}
                options={waiting.map((value) => ({ value, label: t(`signer.${statementCodeKey(SIGNER_ROLES, value)}`) }))}
                value={role}
                onChange={setRole}
            />
            <DayField id="erp-statement-sign-day" label={t('sign.day')} value={signedOn} onChange={setSignedOn} from={sofiaDayOf(set.createdAt)} to={today} />
            <PaperFields id="erp-statement-sign-paper" title={t('sign.paper')} value={paper} onChange={setPaper} />
        </StatementFormModal>
    );
}
