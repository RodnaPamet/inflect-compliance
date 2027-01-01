'use client';

/** End the record of who files with НАП (Inflect Business). It cannot be taken back; a new one is recorded instead. */
import { useState } from 'react';
import { NAP_AUTHORITIES_PATH, NAP_REVOCATION_CODES, type SetupAuthority } from '@/lib/erp/setup-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { PickField } from './fields';

const REFUSALS = { ERP_STALE_VERSION: 'erp.setup.refusal.ERP_STALE_VERSION' } as const;

export function NapRevokeModal({ authority, onClose, onDone, onStale }: {
    authority: SetupAuthority;
    onClose: () => void;
    onDone: (message: string) => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const [code, setCode] = useState<string>('MANDATE_ENDED');
    const act = useDocAct('erp-nap-revoke', REFUSALS, { onStale });
    async function save() {
        if (await act.send(`${NAP_AUTHORITIES_PATH}/${authority.id}/revoke`, { revocationCode: code, expectedVersion: authority.version })) onDone(t('erp.setup.authority.revoked'));
    }
    return (
        <ActModal
            id="erp-setup-nap-revoke"
            title={t('erp.setup.authority.revokeTitle')}
            description={t('erp.setup.authority.revokeDescription', { who: authority.representativeRef })}
            confirm={t('erp.setup.authority.revoke')}
            danger
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            <PickField
                id="erp-setup-nap-reason"
                label={t('erp.setup.authority.revokeReason')}
                options={NAP_REVOCATION_CODES.map((value) => ({ value, label: t(`erp.setup.napRevocation.${value}`) }))}
                value={code}
                onChange={setCode}
            />
        </ActModal>
    );
}
