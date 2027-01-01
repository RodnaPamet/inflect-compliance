'use client';

/**
 * Each area of a move (Inflect Business P27): who writes it, and what the owner
 * may do with it now. An act the server would refuse is not offered; its
 * reason is said instead.
 */
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { AREA_RETURN_CODES, AREA_VARIANT, knownOr, variantIn, type CutoverArea, type CutoverWire } from '@/lib/erp/cutover/cutover-ui';
import type { ErpArea, ErpAreaState } from '@/lib/erp/cutover/areas';
import type { ClosePersonName } from '../../close/use-people';
import { useCutoverRefusal } from '../use-cutover-send';
import type { CutoverStep } from './CutoverStepModal';

export function CutoverAreas({ cutover, nameOf, onStep }: { cutover: CutoverWire; nameOf: ClosePersonName; onStep: (step: CutoverStep) => void }) {
    const t = useTranslations('modules');
    const refusal = useCutoverRefusal();
    const { can, blocked } = cutover;

    function historyOf(a: CutoverArea): string {
        const former = cutover.formerSystemLabel ?? t('erp.cutover.one.formerFallback');
        switch (a.domainState as ErpAreaState) {
            case 'NATIVE':
                return t('erp.cutover.areas.inErp', { day: a.nativeFrom ? formatDate(a.nativeFrom) : '—', who: nameOf(a.nativeByUserId, 'by') });
            case 'RETURNED':
                return t('erp.cutover.areas.returned', { when: a.returnedAt ? formatDateTime(a.returnedAt) : '—', who: nameOf(a.returnedByUserId, 'by'), why: t(`erp.cutover.returnCode.${knownOr(AREA_RETURN_CODES, a.returnedCode)}`) });
            case 'ABANDONED':
                return t('erp.cutover.areas.leftOut', { former });
            default:
                return t('erp.cutover.areas.waiting', { former });
        }
    }

    return (
        <ul className="space-y-default" id="erp-cutover-area-list">
            {cutover.areas.map((a) => {
                const area = a.domain as ErpArea;
                const held = blocked.areas.find((b) => b.area === area) ?? null;
                const acts = [
                    { kind: 'activate' as const, offered: can.activate.includes(area) },
                    { kind: 'return' as const, offered: can.return.includes(area) },
                    { kind: 'leave' as const, offered: can.abandonArea.includes(area) },
                ].filter((x) => x.offered);
                const waitsForOwner = a.domainState === 'FROZEN' && !held && !can.activate.includes(area);
                return (
                    <li key={a.id} data-testid={`erp-cutover-area-row-${area}`}>
                        <Card className="flex flex-wrap items-start justify-between gap-compact">
                            <div className="min-w-0 flex-1 space-y-tight">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <Heading level={2}>{t(`erp.cutover.area.${area}`)}</Heading>
                                    <StatusBadge variant={variantIn(AREA_VARIANT, a.domainState)}>{t(`erp.cutover.areaState.${a.domainState as ErpAreaState}`)}</StatusBadge>
                                </div>
                                <p className="text-sm text-content-muted">{historyOf(a)}</p>
                                {held && (
                                    <p className="text-sm text-content-default" data-testid={`erp-cutover-blocked-${area}`}>
                                        {t(held.act === 'ACTIVATE' ? 'erp.cutover.areas.notYet' : 'erp.cutover.areas.stays')} {refusal(held.reason)}
                                    </p>
                                )}
                                {waitsForOwner && <p className="text-sm text-content-muted">{t('erp.cutover.areas.ownerStarts')}</p>}
                            </div>
                            {acts.length > 0 && (
                                <div className="flex flex-wrap gap-compact">
                                    {acts.map(({ kind }) => (
                                        <Button key={kind} variant="secondary" size="sm" onClick={() => onStep({ kind, area })} id={`erp-cutover-${kind}-${area}`}>
                                            {t(`erp.cutover.areas.act.${kind}`)}
                                        </Button>
                                    ))}
                                </div>
                            )}
                        </Card>
                    </li>
                );
            })}
        </ul>
    );
}
