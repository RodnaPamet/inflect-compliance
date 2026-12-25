'use client';

/** Make every form of the declaration ready to file: who files under which authorisation, and who answers for it (Inflect Business P24). */
import { useState } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { FilingChoices } from '@/app-layer/usecases/erp/hr/declarations/choices';
import type { DeclarationDetail } from '@/app-layer/usecases/erp/hr/declarations/views';
import { declarationPath, filingChoicesPath } from '@/lib/erp/declarations/declarations-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ChoiceField } from '../../../tax/fields';
import { HrDialog } from '../../HrDialog';
import { useCommandId } from '../../use-hr-ui';
import { useDeclarationSend, useDeclarationWords } from '../use-declarations';

export function PrepareFilingModal({ d, ...dialog }: { d: DeclarationDetail; onDone: () => void; onReread: () => void; onClose: () => void }) {
    const { t } = useDeclarationWords();
    const send = useDeclarationSend();
    const commandIdFor = useCommandId();
    const { data, error } = useTenantSWR<FilingChoices>(filingChoicesPath(d.bookId), { keepPreviousData: false });
    const [authorityId, setAuthorityId] = useState('');
    const [ownerUserId, setOwnerUserId] = useState('');
    const none = data !== undefined && data.authorities.length === 0;
    return (
        <HrDialog
            {...dialog}
            id="erp-filing-prepare"
            title={t('erp.declarations.filing.prepare.title')}
            description={t('erp.declarations.filing.prepare.desc')}
            submitLabel={t('erp.declarations.filing.prepare.submit')}
            blocked={!d.can.prepareAttempt || none}
            version={null}
            send={() => {
                if (!authorityId) return t('erp.filings.need.authority');
                if (!ownerUserId) return t('erp.filings.need.owner');
                const draft = { authorityId, ownerUserId };
                return send(`${declarationPath(d.id)}/attempts`, { ...draft, commandId: commandIdFor(draft) });
            }}
        >
            {error && !data && <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice>}
            {none && (
                <InlineNotice variant="warning" id="erp-filing-prepare-no-authority">
                    {t('erp.declarations.filing.prepare.authorityMissing')}
                </InlineNotice>
            )}
            <ChoiceField
                id="erp-filing-prepare-authority"
                label={t('erp.filings.attempt.authority')}
                description={t('erp.filings.attempt.authorityHint')}
                options={(data?.authorities ?? []).map((a) => ({ value: a.id, label: t('erp.declarations.filing.prepare.authorityOption', { name: a.representativeRef, day: formatDate(a.validTo) }) }))}
                value={authorityId}
                onChange={setAuthorityId}
            />
            <ChoiceField
                id="erp-filing-prepare-owner"
                label={t('erp.filings.calendar.colOwner')}
                description={t('erp.filings.attempt.ownerHint')}
                options={(data?.owners ?? []).map((o) => ({ value: o.userId, label: o.name ?? t('erp.hr.common.nameUnknown') }))}
                value={ownerUserId}
                onChange={setOwnerUserId}
                search
            />
        </HrDialog>
    );
}
