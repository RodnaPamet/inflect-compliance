'use client';

/** How the figure of one item was worked out, one line for each thing that was done (Infleqt Audit 7c): whoever has a calculator can do it again. */
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import type { WorkingStep } from '@/lib/audit-inventory/valuation-steps';
import { withoutSign } from '@/lib/audit-inventory/result-groups';
import { stepSaid } from '@/lib/audit-inventory/valuation-words';

import { useValuationWords } from '../_components/valuation-ui';

export function Working({ id, side, steps, unit }: { id: string; side: 'selling' | 'purchase'; steps: readonly WorkingStep[]; unit: string | null }) {
    const { t, money, decimal, pieces, said } = useValuationWords();
    const shown = ({ result, rounded }: WorkingStep) => `${rounded ? '≈ ' : ''}${money(result, null)}`;
    /** What stands before the equals sign. */
    const typed = (step: WorkingStep, before: WorkingStep | undefined): string | null => {
        const { kind, of, by, result } = step;
        if (kind === 'FOR_ONE') return `${money(of[0]!, null)} ÷ ${pieces(of[1]!, unit)}`;
        if (kind === 'DIFFERENCE') return (result.startsWith('-') ? [of[1]!, of[0]!] : [of[0]!, of[1]!]).map((one) => money(one, null)).join(' − ');
        return by && before ? `${shown(before)} ${by.sign} ${decimal(by.number)}` : null;
    };
    return (
        <div className="space-y-tight" id={id}>
            <Heading level={3} className="text-sm">
                {t('step.title')}
            </Heading>
            <ol className="space-y-tight">
                {steps.map((step, i) => {
                    const sum = typed(step, steps[i - 1]);
                    return (
                        <ShadedRow as="li" key={step.kind} className="text-sm wrap-anywhere">
                            <span className="block text-xs text-content-muted">{stepSaid(step, side, said(null))}</span>
                            <span className="tabular-nums text-content-default">
                                {sum && `${sum} = `}
                                <span className="font-medium text-content-emphasis">
                                    {step.kind === 'DIFFERENCE' ? money(withoutSign(step.result), step.currency) : `${shown(step)} ${step.currency}`}
                                </span>
                            </span>
                        </ShadedRow>
                    );
                })}
            </ol>
            {steps.some(({ rounded }) => rounded) && <p className="text-xs text-content-muted">{t('step.rounded')}</p>}
        </div>
    );
}
