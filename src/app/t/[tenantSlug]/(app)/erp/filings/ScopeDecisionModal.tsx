'use client';

/** Approve or decline a stated position (Inflect Business P19), saying what the choice does. */
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { FilingScopeRowWire } from '@/lib/erp/filing/filing-ui';
import { CloseFormModal } from '../close/CloseFormModal';
import { useFilingSend } from './use-filing-send';

export type ScopeOutcome = 'APPROVED' | 'DECLINED';
const STALE = ['ERP_FILING_SCOPE_DECIDED'];

export function ScopeDecisionModal({
    scope,
    outcome,
    own,
    onClose,
    onStale,
    onDone,
}: {
    scope: Pick<FilingScopeRowWire, 'id' | 'version' | 'scopeDecision'>;
    outcome: ScopeOutcome;
    own: boolean;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, send } = useFilingSend(onStale, STALE);
    const key = outcome === 'DECLINED' ? 'DECLINED' : scope.scopeDecision;

    async function submit() {
        if (await send(`/erp/filings/scope/${scope.id}/decision`, { expectedVersion: scope.version, outcome })) onDone();
    }

    return (
        <CloseFormModal
            id="erp-scope-decide"
            title={t(`erp.filings.scope.decide.${key}.title`)}
            description={t(`erp.filings.scope.decide.${key}.description`)}
            confirmLabel={t(outcome === 'APPROVED' ? 'erp.filings.scope.approve' : 'erp.filings.scope.decline')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {own && outcome === 'APPROVED' && <InlineNotice variant="warning">{t('erp.filings.alone')}</InlineNotice>}
        </CloseFormModal>
    );
}
