'use client';

/** How many valuations of an audit have no conclusion, one from before the last change, or no review (Infleqt Audit 7c). It is said, and stops nothing. */
import type { ToConcludeView } from '@/app-layer/usecases/audit-inventory';

import { useValuationWords } from './valuation-ui';

export function ValuationsToConclude({ valuations }: { valuations: ToConcludeView }) {
    const { t } = useValuationWords();
    const said = (['withoutConclusion', 'conclusionOutOfDate', 'notReviewed'] as const).filter((what) => valuations[what] > 0).map((what) => t(`howMany.${what}`, { count: valuations[what] }));
    return said.length === 0 ? null : (
        <p className="text-sm text-content-default" id="valuations-to-conclude">
            {said.join(' ')}
        </p>
    );
}
