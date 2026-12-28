'use client';

/** Approve and Reject, offered as the server says the reader may (Inflect Business P25.2c). */
import { Button } from '@/components/ui/button';
import { useErpT } from '../_shared/use-erp-ui';
import type { Decision } from './DecisionModal';

export function DecisionButtons({ id, can, writesActive, onDecide }: {
    id: string;
    can: { approve: boolean; reject: boolean };
    writesActive: boolean;
    onDecide: (decision: Decision) => void;
}) {
    const t = useErpT();
    if (!can.approve && !can.reject) return null;
    return (
        <span className="flex flex-wrap gap-compact">
            {can.reject && (
                <Button variant="ghost" size="sm" onClick={() => onDecide('REJECT')} id={`${id}-reject`}>
                    {t('erp.inventory.reject')}
                </Button>
            )}
            {can.approve && writesActive && (
                <Button variant="secondary" size="sm" onClick={() => onDecide('APPROVE')} id={`${id}-approve`}>
                    {t('erp.inventory.approve')}
                </Button>
            )}
        </span>
    );
}
