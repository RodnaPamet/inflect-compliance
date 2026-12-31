'use client';

/** One mandate beside the list: whom it names, the paper it rests on, and putting it in force or ending it. */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { CopyText } from '@/components/ui/copy-text';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { benefitPath, MANDATE_STATE_VARIANT } from '@/lib/erp/benefits/benefits-ui';
import { MANDATE_REVOCATION_CODES } from '@/lib/erp/benefits/contract';
import type { NoiMandateView } from '@/lib/erp/benefits/wire';
import { Facts } from '../../Facts';
import { HrDialog } from '../../HrDialog';
import { useHrSend, useHrT } from '../../use-hr-ui';
import { Choice } from '../fields';
import { validityText } from './MandatesClient';

export function MandateSheet({ mandate: m, viewerId, onClose, onChanged }: { mandate: NoiMandateView; viewerId: string; onClose: () => void; onChanged: () => void }) {
    const t = useHrT();
    const send = useHrSend();
    const [act, setAct] = useState<'activate' | 'revoke' | null>(null);
    const [code, setCode] = useState('');
    const name = m.signerName || t('erp.hr.common.nameUnknown');
    const dialog = {
        version: m.version,
        onClose: () => setAct(null),
        onReread: onChanged,
        onDone: () => {
            setAct(null);
            onChanged();
        },
    };
    return (
        <>
            <Sheet open onOpenChange={(next) => !next && act === null && onClose()} size="md" title={name}>
                <Sheet.Header title={name} description={t('erp.benefits.mandates.sheetHint')} />
                <Sheet.Body>
                    <div className="space-y-default">
                        <StatusBadge variant={MANDATE_STATE_VARIANT[m.state]} size="sm">
                            {t(`erp.benefits.mandates.state.${m.state}`)}
                        </StatusBadge>
                        {m.state === 'REQUESTED' && !m.can.activate && (
                            <InlineNotice variant="info" id="erp-noi-mandate-waits">
                                {t(m.signerUserId === viewerId ? 'erp.benefits.mandates.waitsYours' : 'erp.benefits.mandates.waits')}
                            </InlineNotice>
                        )}
                        <Facts
                            items={[
                                { label: t('erp.benefits.mandates.col.validity'), value: validityText(t, m) },
                                { label: t('erp.benefits.mandates.col.evidence'), value: m.evidenceReference },
                                { label: t('erp.benefits.evidence.checksum'), value: <CopyText value={m.evidenceSha256} className="break-all" label={t('erp.benefits.evidence.copy')}>{m.evidenceSha256}</CopyText> },
                                { label: t('erp.benefits.mandates.requestedBy'), value: m.requestedByName || t('erp.hr.common.nameUnknown') },
                                ...(m.activatedByName ? [{ label: t('erp.benefits.mandates.activatedBy'), value: m.activatedByName }] : []),
                                ...(m.revocationCode ? [{ label: t('erp.benefits.mandates.revokedFor'), value: t(`erp.benefits.mandates.code.${m.revocationCode}`) }] : []),
                            ]}
                        />
                    </div>
                </Sheet.Body>
                {(m.can.activate || m.can.revoke) && (
                        <Sheet.Actions>
                            {m.can.revoke && (
                                <Button variant="secondary" size="sm" onClick={() => setAct('revoke')} id="erp-noi-mandate-revoke">
                                    {t('erp.benefits.mandates.revoke.open')}
                                </Button>
                            )}
                            {m.can.activate && (
                                <Button variant="primary" size="sm" onClick={() => setAct('activate')} id="erp-noi-mandate-activate">
                                    {t('erp.benefits.mandates.activate.open')}
                                </Button>
                            )}
                        </Sheet.Actions>
                )}
            </Sheet>
            {act === 'activate' && (
                <HrDialog
                    {...dialog}
                    id="noi-mandate-activate"
                    title={t('erp.benefits.mandates.activate.title')}
                    description={t('erp.benefits.mandates.activate.description', { name })}
                    submitLabel={t('erp.benefits.mandates.activate.submit')}
                    blocked={!m.can.activate}
                    send={(expectedVersion) => send(benefitPath.mandateStep(m.id, 'activation'), { expectedVersion })}
                />
            )}
            {act === 'revoke' && (
                <HrDialog
                    {...dialog}
                    id="noi-mandate-revoke"
                    title={t('erp.benefits.mandates.revoke.title')}
                    description={t('erp.benefits.mandates.revoke.description', { name })}
                    submitLabel={t('erp.benefits.mandates.revoke.submit')}
                    destructive
                    blocked={!m.can.revoke}
                    send={(expectedVersion) => (code === '' ? t('erp.benefits.need.code') : send(benefitPath.mandateStep(m.id, 'revocation'), { expectedVersion, code }))}
                >
                    <Choice
                        id="noi-mandate-revoke-code"
                        label={t('erp.benefits.mandates.revoke.codeLabel')}
                        required
                        options={MANDATE_REVOCATION_CODES.map((c) => ({ value: c, label: t(`erp.benefits.mandates.code.${c}`) }))}
                        value={code}
                        onChange={setCode}
                        placeholder={t('erp.benefits.choose')}
                    />
                </HrDialog>
            )}
        </>
    );
}
