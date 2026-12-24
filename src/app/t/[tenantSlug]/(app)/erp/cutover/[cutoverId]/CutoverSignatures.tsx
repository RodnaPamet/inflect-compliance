'use client';

/** Who signs the frozen figures, and as what (Inflect Business P27). A signature covers this one freeze. */
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { CutoverWire } from '@/lib/erp/cutover/cutover-ui';
import type { ErpCutoverCapacity } from '@/lib/erp/cutover/plan';
import type { ClosePersonName } from '../../close/use-people';

export function CutoverSignatures({ cutover, nameOf, onSign }: { cutover: CutoverWire; nameOf: ClosePersonName; onSign: (capacity: ErpCutoverCapacity) => void }) {
    const t = useTranslations('modules');
    const { freezeHash } = cutover;
    return (
        <div className="space-y-default">
            <InlineNotice variant="info" id="erp-cutover-sign-rule">{t(freezeHash ? 'erp.cutover.signatures.rule' : 'erp.cutover.signatures.waits')}</InlineNotice>
            <ul className="space-y-default" id="erp-cutover-signatures">
                {cutover.capacities.map((capacity) => {
                    const signature = freezeHash ? cutover.signatures.find((s) => s.capacity === capacity && s.signedHash === freezeHash) : undefined;
                    const mine = cutover.can.sign.includes(capacity);
                    return (
                        <li key={capacity} data-testid={`erp-cutover-signature-${capacity}`}>
                            <Card className="flex flex-wrap items-start justify-between gap-compact">
                                <div className="min-w-0 flex-1 space-y-tight">
                                    <div className="flex flex-wrap items-center gap-compact">
                                        <Heading level={2}>{t(`erp.cutover.capacity.${capacity}`)}</Heading>
                                        <StatusBadge variant={signature ? 'success' : 'warning'}>{t(signature ? 'erp.cutover.signatures.signed' : 'erp.cutover.signatures.missing')}</StatusBadge>
                                    </div>
                                    <p className="text-sm text-content-muted">
                                        {signature ? t('erp.cutover.signatures.by', { who: nameOf(signature.signedByUserId, 'by'), when: formatDateTime(signature.createdAt) }) : t(`erp.cutover.capacityWho.${capacity}`)}
                                    </p>
                                </div>
                                {mine && (
                                    <Button variant="secondary" size="sm" onClick={() => onSign(capacity)} id={`erp-cutover-sign-${capacity}`}>
                                        {t('erp.cutover.signatures.act')}
                                    </Button>
                                )}
                            </Card>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
