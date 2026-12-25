'use client';

/** The view of the year that is open, and why no filing packet can be prepared while it cannot (Inflect Business P19). */
import { useTranslations } from 'next-intl';
import { citComputed, type CitStep, type CitView } from '@/lib/erp/cit/cit-ui';
import { PacketPanel } from '../packets/PacketPanel';
import { AmountsView } from './AmountsView';
import { ComputationView } from './ComputationView';
import type { CitPageProps } from './CorporateTaxClient';
import { FactsView } from './FactsView';

export function CitBody({ view, step, ...page }: CitPageProps & { view: CitView; step: CitStep }) {
    const t = useTranslations('modules.erp.corporateTax');
    if (view === 'amounts') return <AmountsView {...page} />;
    if (view === 'facts') return <FactsView {...page} />;
    if (view === 'computation') return <ComputationView {...page} />;
    const locked = citComputed(page.data)?.basis === 'LOCKED';
    return (
        <PacketPanel
            tenantSlug={page.tenantSlug}
            bookId={page.bookId}
            service="CIT_ANNUAL_RETURN"
            periodLabel={page.year}
            canPrepare={page.canManage && locked}
            blockedNote={!locked ? t(step === 'NO_RULES' ? 'packets.rulesMissing' : 'packets.notLocked', { year: page.year }) : page.canManage ? undefined : t('packets.notYours')}
        />
    );
}
