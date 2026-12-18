'use client';

/**
 * Whether the workspace's campaigns are held (Inflect Business P09.2b). CRM
 * holds every campaign when the mail sink's record is ahead of its own, the
 * sign of a restored backup: nothing is sent until a sales manager releases
 * the hold, after CRM has read the sink's whole record back. Shown on every
 * marketing page while the hold stands; a sales manager is offered the release.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCrmT } from '../_shared/use-crm-ui';
import { DISPATCH_HOLD_PATH, type DispatchHoldWire } from './marketing-ui';
import { ReleaseHoldModal } from './ReleaseHoldModal';

export function DispatchHoldBanner({ idPrefix, onReleased }: { idPrefix: string; onReleased?: () => void }) {
    const t = useCrmT();
    const read = useTenantSWR<DispatchHoldWire>(DISPATCH_HOLD_PATH);
    const [releasing, setReleasing] = useState(false);
    const [released, setReleased] = useState(false);
    const hold = read.data;

    if (released && !hold?.held) {
        return (
            <InlineNotice variant="success" id={`${idPrefix}-released`} onDismiss={() => setReleased(false)}>
                {t('crm.marketing.hold.released')}
            </InlineNotice>
        );
    }
    if (!hold?.held) return null;
    return (
        <>
            <InlineNotice variant="warning" title={t('crm.marketing.hold.title')} id={idPrefix}>
                <div className="space-y-tight">
                    <p>{t('crm.marketing.hold.body', { when: hold.heldAt ? formatDateTime(hold.heldAt) : '—' })}</p>
                    <p className="text-xs">{t('crm.marketing.hold.readBack', { read: hold.feedCursor, head: hold.sinkHead })}</p>
                    {hold.canRelease ? (
                        <Button variant="secondary" size="sm" onClick={() => setReleasing(true)} id={`${idPrefix}-release`}>
                            {t('crm.marketing.hold.release')}
                        </Button>
                    ) : (
                        <p className="text-xs">{t('crm.marketing.hold.whoReleases')}</p>
                    )}
                </div>
            </InlineNotice>
            {releasing && hold.version !== null && (
                <ReleaseHoldModal
                    hold={hold}
                    onClose={() => setReleasing(false)}
                    onDone={async (outcome) => {
                        setReleasing(false);
                        if (outcome.kind === 'released') {
                            await read.mutate(outcome.hold, { revalidate: false });
                            setReleased(true);
                            onReleased?.();
                        } else {
                            await read.mutate();
                        }
                    }}
                />
            )}
        </>
    );
}
