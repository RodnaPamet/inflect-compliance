'use client';

/** How many test counts of an audit have no conclusion, one from before the last change, or no review (Infleqt Audit 7b-2). It is said, and stops nothing. */
import type { InventoryReadinessView } from '@/app-layer/usecases/audit-inventory';

import { useCountWords } from './count-ui';

export function ToConclude({ counts }: { counts: InventoryReadinessView['counts'] }) {
    const { t } = useCountWords();
    const said = (['withoutConclusion', 'conclusionOutOfDate', 'notReviewed'] as const).filter((what) => counts[what] > 0).map((what) => t(`conclusion.howMany.${what}`, { count: counts[what] }));
    return said.length === 0 ? null : (
        <p className="text-sm text-content-default" id="counts-to-conclude">
            {said.join(' ')}
        </p>
    );
}
