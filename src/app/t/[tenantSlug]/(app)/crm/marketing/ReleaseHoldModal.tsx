'use client';

/**
 * Release the workspace's campaign hold (Inflect Business P09.2b): a sales
 * manager, in person, naming the version on screen. CRM reads the sink's
 * whole record back first, replaying any stop it lost; the release is refused
 * while that read is incomplete, and asks again. Releasing sends nothing:
 * each held campaign stays paused until somebody resumes it.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';
import { DISPATCH_HOLD_PATH, type DispatchHoldWire } from './marketing-ui';

export type ReleaseHoldOutcome = { kind: 'released'; hold: DispatchHoldWire } | { kind: 'reread' };

export function ReleaseHoldModal({
    hold,
    onClose,
    onDone,
}: {
    hold: DispatchHoldWire;
    onClose: () => void;
    onDone: (outcome: ReleaseHoldOutcome) => void | Promise<void>;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function release() {
        setError(null);
        setSaving(true);
        const result = await crmSend<DispatchHoldWire>(
            apiUrl(`${DISPATCH_HOLD_PATH}/release`),
            'POST',
            { expectedVersion: hold.version },
            t('crm.marketing.hold.releaseForm.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            if (result.reason === 'CRM_MARKETING_HOLD_UNRECONCILED') {
                setError(t('crm.marketing.hold.releaseForm.unreconciled'));
                return;
            }
            // Read again: somebody else moved the hold, or released it first.
            if (result.reason === 'CRM_STALE_VERSION' || result.reason === 'CRM_MARKETING_NOT_HELD') {
                await onDone({ kind: 'reread' });
                return;
            }
            setError(result.message);
            return;
        }
        await onDone({ kind: 'released', hold: result.body });
    }

    const title = t('crm.marketing.hold.releaseForm.title');
    const description = t('crm.marketing.hold.releaseForm.description');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="sm"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <p className="text-sm text-content-default">{t('crm.marketing.hold.releaseForm.nothingSent')}</p>
                    {error && (
                        <InlineNotice variant="error" id="crm-marketing-hold-release-error">
                            {error}
                        </InlineNotice>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void release()} disabled={saving} loading={saving} id="crm-marketing-hold-release-confirm">
                        {t('crm.marketing.hold.releaseForm.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
