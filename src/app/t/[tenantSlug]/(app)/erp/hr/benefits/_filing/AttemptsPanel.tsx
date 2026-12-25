'use client';

/**
 * The filings of one approved certificate at НОИ's portal. Inflect sends
 * nothing: the person the mandate names files it there and says here what the
 * portal answered. Everybody else reads where it stands.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import type { AttemptView } from '@/app-layer/usecases/erp/hr/declarations/attempt-support';
import { benefitPath } from '@/lib/erp/benefits/benefits-ui';
import type { BenefitCertificateView, NoiMandateView } from '@/lib/erp/benefits/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useHrT } from '../../use-hr-ui';
import { AttemptCard } from './AttemptCard';
import { HandOffModal, PrepareAttemptModal } from './AttemptOpenModals';
import { AttemptStepModal } from './AttemptStepModal';
import { ProtocolModal } from './ProtocolModal';
import type { AttemptAct } from '@/lib/erp/benefits/benefits-ui';

export type FilingAct = AttemptAct | 'HAND_OFF' | 'PROTOCOL';
/** A filing nobody has answered yet: another one may not be opened beside it. */
const OPEN: readonly AttemptView['status'][] = ['READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED'];

export function AttemptsPanel({ certificate: c, ownMandate, onChanged }: { certificate: BenefitCertificateView; ownMandate: NoiMandateView | null; onChanged: () => void }) {
    const t = useHrT();
    const { data, error, mutate } = useTenantSWR<{ attempts: readonly AttemptView[]; dispatchActive: boolean }>(benefitPath.certificateStep(c.id, 'attempts'));
    const [preparing, setPreparing] = useState(false);
    const [act, setAct] = useState<{ id: string; act: FilingAct } | null>(null);
    const reread = () => {
        void mutate();
        onChanged();
    };
    const close = () => {
        setPreparing(false);
        setAct(null);
    };
    const done = () => {
        close();
        reread();
    };
    if (!data) {
        return (
            <p className="text-sm text-content-muted" role="status">
                {t(error ? 'erp.benefits.filing.loadFailed' : 'erp.hr.common.loading')}
            </p>
        );
    }
    const files = c.can.readContent;
    const mayPrepare = files && ownMandate !== null && c.result === 'PENDING' && !data.attempts.some((a) => OPEN.includes(a.status));
    const inHand = act ? (data.attempts.find((a) => a.id === act.id) ?? null) : null;
    const dialog = { onClose: close, onReread: reread, onDone: done };
    return (
        <section className="space-y-default border-t border-border-subtle pt-default" aria-label={t('erp.benefits.filing.title')} data-filing={c.sequence}>
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={3}>{t('erp.benefits.filing.title')}</Heading>
                {mayPrepare && (
                    <Button variant="secondary" size="sm" onClick={() => setPreparing(true)} id="erp-benefit-filing-prepare">
                        {t('erp.benefits.filing.prepare.open')}
                    </Button>
                )}
            </div>
            {!data.dispatchActive && c.result === 'PENDING' && (
                <InlineNotice variant="info" id="erp-benefit-filing-paused" title={t('erp.benefits.filing.pausedTitle')}>
                    {t('erp.benefits.filing.paused')}
                </InlineNotice>
            )}
            {data.attempts.length === 0 && <p className="text-sm text-content-muted">{t(files ? 'erp.benefits.filing.empty' : 'erp.benefits.filing.waiting')}</p>}
            <div className="divide-y divide-border-subtle">
                {data.attempts.map((a) => (
                    <AttemptCard key={a.id} attempt={a} files={files} dispatchActive={data.dispatchActive} onAct={(next) => setAct({ id: a.id, act: next })} />
                ))}
            </div>
            {preparing && ownMandate && <PrepareAttemptModal {...dialog} certificate={c} mandateId={ownMandate.id} />}
            {inHand && act?.act === 'HAND_OFF' && <HandOffModal {...dialog} attempt={inHand} dispatchActive={data.dispatchActive} />}
            {inHand && act?.act === 'PROTOCOL' && <ProtocolModal {...dialog} attempt={inHand} />}
            {inHand && act && act.act !== 'HAND_OFF' && act.act !== 'PROTOCOL' && <AttemptStepModal key={act.act} {...dialog} attempt={inHand} act={act.act} />}
        </section>
    );
}
