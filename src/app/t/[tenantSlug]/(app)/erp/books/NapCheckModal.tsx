'use client';

/** What a person found when they looked in НАП's portal whether the representative still has the right (Inflect Business). */
import { useState } from 'react';
import { NAP_AUTHORITIES_PATH, NAP_CHECK_OUTCOMES, type SetupAuthority } from '@/lib/erp/setup-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { PickField } from './fields';

const REFUSALS = {};

export function NapCheckModal({ authority, onClose, onDone }: { authority: SetupAuthority; onClose: () => void; onDone: (message: string) => void }) {
    const t = useErpT();
    const [outcome, setOutcome] = useState<string>('OK');
    const act = useDocAct('erp-nap-check', REFUSALS);
    async function save() {
        if (await act.send(`${NAP_AUTHORITIES_PATH}/${authority.id}/check`, { outcome })) onDone(t('erp.setup.authority.checked'));
    }
    return (
        <ActModal
            id="erp-setup-nap-check"
            title={t('erp.setup.authority.checkTitle')}
            description={t('erp.setup.authority.checkDescription', { who: authority.representativeRef })}
            confirm={t('erp.setup.authority.checkConfirm')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            <PickField
                id="erp-setup-nap-outcome"
                label={t('erp.setup.authority.outcome')}
                options={NAP_CHECK_OUTCOMES.map((value) => ({ value, label: t(`erp.setup.napOutcome.${value}`) }))}
                value={outcome}
                onChange={setOutcome}
            />
        </ActModal>
    );
}
