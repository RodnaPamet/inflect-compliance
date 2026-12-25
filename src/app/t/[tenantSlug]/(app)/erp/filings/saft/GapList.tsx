'use client';

/**
 * What a period's file still lacks (Inflect Business P19), each with the
 * place where it is set. The codes are named where a person knows them; a
 * record named only by its id is counted, never printed.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import type { SaftReadiness, SaftReadinessItem } from '@/lib/erp/saft/contract';
import { isSaftGap, isSaftWarning, SAFT_GAP_GOAL, SAFT_GAPS_NAMING_CODES, type SaftPlace } from '@/lib/erp/saft/saft-ui';
import { useVatTreatmentWords } from './use-vat-words';

/** How many codes a row names before it says how many more there are. */
const NAMED = 12;

export function GapList({ tenantSlug, gaps, onGo }: { tenantSlug: string; gaps: readonly SaftReadinessItem[]; onGo: (place: Partial<SaftPlace>) => void }) {
    const t = useTranslations('modules.erp.saft');
    const vatWords = useVatTreatmentWords();
    const named = (gap: SaftReadinessItem) => {
        if (!SAFT_GAPS_NAMING_CODES.has(gap.code) || gap.subjects.length === 0) return null;
        const list = gap.subjects.slice(0, NAMED).map((s) => (gap.code === 'VAT_TREATMENT_UNMAPPED' ? vatWords(s) : s)).join(', ');
        const rest = gap.count - Math.min(NAMED, gap.subjects.length);
        return rest > 0 ? t('gaps.namedMore', { list, count: rest }) : t('gaps.named', { list });
    };
    const action = (code: string) => {
        if (!isSaftGap(code)) return null;
        const goal = SAFT_GAP_GOAL[code];
        if (!goal) return null;
        const words = t(`gapAction.${code}`);
        const id = `erp-saft-gap-${code}-go`;
        if ('place' in goal) {
            return (
                <Button variant="secondary" size="sm" onClick={() => onGo(goal.place)} id={id}>
                    {words}
                </Button>
            );
        }
        const pages = { close: `/t/${tenantSlug}/erp/close`, tax: `/t/${tenantSlug}/erp/tax`, accounting: `/t/${tenantSlug}/erp/accounting` };
        return (
            <Link href={pages[goal.page]} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id={id}>
                {words}
            </Link>
        );
    };
    return (
        <ul className="space-y-compact text-sm" id="erp-saft-gaps">
            {gaps.map((gap) => {
                const code = isSaftGap(gap.code) ? gap.code : 'OTHER';
                const names = named(gap);
                return (
                    <ShadedRow as="li" key={gap.code} className="flex flex-col gap-compact sm:flex-row sm:items-start sm:justify-between" data-testid={`erp-saft-gap-${gap.code}`}>
                        <div className="min-w-0 space-y-tight">
                            <div className="flex flex-wrap items-center gap-tight">
                                <span className="font-medium text-content-emphasis">{t(`gap.${code}`)}</span>
                                {gap.count > 1 && <StatusBadge variant="warning">{t('gaps.count', { count: gap.count })}</StatusBadge>}
                            </div>
                            <p className="text-content-muted">{t(`gapHelp.${code}`)}</p>
                            {names && <p className="break-words text-content-default">{names}</p>}
                        </div>
                        <div className="shrink-0">{action(gap.code)}</div>
                    </ShadedRow>
                );
            })}
        </ul>
    );
}

/** What a person should look at before the file is prepared, though it does not stop them. */
export function WarningList({ warnings }: { warnings: SaftReadiness['warnings'] }) {
    const t = useTranslations('modules.erp.saft');
    return (
        <ul className="space-y-compact text-sm" id="erp-saft-warnings">
            {warnings.map(({ code, count }) => (
                <ShadedRow as="li" key={code} className="space-y-tight" data-testid={`erp-saft-warning-${code}`}>
                    <div className="flex flex-wrap items-center gap-tight">
                        <span className="font-medium text-content-emphasis">{t(isSaftWarning(code) ? `warning.${code}` : 'gap.OTHER')}</span>
                        <StatusBadge variant="warning">{t('gaps.count', { count })}</StatusBadge>
                    </div>
                    <p className="text-content-muted">{t(isSaftWarning(code) ? `warningHelp.${code}` : 'gapHelp.OTHER')}</p>
                </ShadedRow>
            ))}
        </ul>
    );
}
