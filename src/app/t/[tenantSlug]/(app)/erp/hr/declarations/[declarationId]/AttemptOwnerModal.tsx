'use client';

/** Somebody else answers for the filing from now on (Inflect Business P24). */
import { useState } from 'react';
import type { FilingChoices } from '@/app-layer/usecases/erp/hr/declarations/choices';
import { attemptStepsPath, filingChoicesPath } from '@/lib/erp/declarations/declarations-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ChoiceField } from '../../../tax/fields';
import { HrDialog } from '../../HrDialog';
import { useCommandId } from '../../use-hr-ui';
import { useDeclarationSend, useDeclarationWords } from '../use-declarations';
import type { AttemptDialogProps } from './AttemptCard';

export function AttemptOwnerModal({ attempt, ...dialog }: AttemptDialogProps) {
    const { t } = useDeclarationWords();
    const send = useDeclarationSend();
    const commandIdFor = useCommandId();
    const { data } = useTenantSWR<FilingChoices>(filingChoicesPath(attempt.bookId), { keepPreviousData: false });
    const [ownerUserId, setOwnerUserId] = useState('');
    return (
        <HrDialog
            {...dialog}
            id="erp-filing-owner"
            title={t('erp.filings.attempt.confirm.owner.title')}
            description={t('erp.filings.attempt.confirm.owner.description')}
            submitLabel={t('erp.filings.attempt.confirm.owner.confirm')}
            version={attempt.version}
            send={(expectedVersion) => {
                if (!ownerUserId) return t('erp.filings.need.otherOwner');
                const draft = { step: 'OWNER_CHANGED', expectedVersion, ownerUserId };
                return send(attemptStepsPath(attempt.id), { ...draft, commandId: commandIdFor(draft) });
            }}
        >
            <ChoiceField
                id="erp-filing-owner-who"
                label={t('erp.filings.calendar.colOwner')}
                options={(data?.owners ?? []).filter((o) => o.userId !== attempt.ownerUserId).map((o) => ({ value: o.userId, label: o.name ?? t('erp.hr.common.nameUnknown') }))}
                value={ownerUserId}
                onChange={setOwnerUserId}
                search
            />
        </HrDialog>
    );
}
