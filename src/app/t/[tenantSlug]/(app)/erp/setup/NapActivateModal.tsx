'use client';

/** A second person confirms who files with НАП (Inflect Business), with the one-time code its author gave them. */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { NAP_AUTHORITIES_PATH, type SetupAuthority } from '@/lib/erp/setup-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';

const REFUSALS = {
    ERP_NAP_AUTHORITY_SAME_PERSON: 'erp.setup.refusal.ERP_NAP_AUTHORITY_SAME_PERSON',
    ERP_NAP_AUTHORITY_NOT_REQUESTED: 'erp.setup.refusal.ERP_NAP_AUTHORITY_NOT_REQUESTED',
    ERP_NAP_ACTIVATION_CODE_INVALID: 'erp.setup.refusal.ERP_NAP_ACTIVATION_CODE_INVALID',
    ERP_STALE_VERSION: 'erp.setup.refusal.ERP_STALE_VERSION',
} as const;

export function NapActivateModal({ authority, onClose, onDone, onStale }: {
    authority: SetupAuthority;
    onClose: () => void;
    onDone: (message: string) => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const [code, setCode] = useState('');
    const act = useDocAct('erp-nap-activate', REFUSALS, { onStale });

    async function save() {
        const activationCode = code.trim();
        if (!activationCode) {
            act.setError(t('erp.setup.authority.needCode'));
            return;
        }
        if (await act.send(`${NAP_AUTHORITIES_PATH}/${authority.id}/activate`, { activationCode, expectedVersion: authority.version })) onDone(t('erp.setup.authority.activated'));
    }

    return (
        <ActModal
            id="erp-setup-nap-activate"
            title={t('erp.setup.authority.activateTitle')}
            description={t('erp.setup.authority.activateDescription', { who: authority.representativeRef })}
            confirm={t('erp.setup.authority.activate')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            <FormField label={t('erp.setup.authority.code')} description={t('erp.setup.authority.codeHint')} required>
                <Input id="erp-setup-nap-activate-code" value={code} onChange={(e) => setCode(e.target.value)} maxLength={100} autoComplete="off" />
            </FormField>
        </ActModal>
    );
}
