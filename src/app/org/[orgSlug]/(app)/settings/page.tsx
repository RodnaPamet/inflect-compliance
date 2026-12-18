import { notFound } from 'next/navigation';

import { getTranslations } from 'next-intl/server';

import { getOrgCtx } from '@/app-layer/context';
import { getOrgAgentSwitches } from '@/app-layer/usecases/org-agent-switches';
import { getOrgAgentTurnCaps } from '@/app-layer/usecases/org-agent-turn-caps';
import { getEvalNightlySwitches } from '@/app-layer/usecases/eval-nightly-switches';
import { Heading } from '@/components/ui/typography';
import { env } from '@/env';
import { evalsCardVisible } from '@/lib/evals/evals-card-visibility';
import { getDateFormatters } from '@/lib/i18n/date-format-server';
import { OrgAgentSwitchesSection } from './OrgAgentSwitchesSection';
import { OrgEvaluationsCard } from './OrgEvaluationsCard';
import { OrgSettingsIntro } from './OrgSettingsIntro';
import { FirmDetailsCard } from './FirmDetailsCard';
import { FirmRequestFieldsCard } from './FirmRequestFieldsCard';
import { getFirmRequestFields } from '@/app-layer/usecases/firm-request-fields';

/**
 * Organization settings (#4557). The two agent switches an organization
 * decides for its workspaces when the deployment leaves them open, the
 * per-turn limits it sets as the ceiling for them (#4594), and — for
 * an org admin of any organization the operator has not opted out in
 * `EVALS_CARD_HIDDEN_ORG_SLUGS` — a card describing the platform's three LLM
 * evaluation nightlies with each one's on/off state (owner decisions
 * 2026-11-12 and 2026-11-27). Only an ORG_OWNER of an operator organization
 * (`EVALS_SWITCH_ORG_SLUGS`) gets the switches; the usecase decides and the
 * card renders its `canSwitch`.
 *
 * Every org member who can see the portfolio may read it; only
 * `canManageAgentSwitches` (ORG_ADMIN) may change a switch, and the section
 * says so to everybody else. Non-members collapse to `notFound()` through
 * `getOrgCtx`, as the rest of the org tree does.
 */
export const dynamic = 'force-dynamic';

interface PageProps {
    params: Promise<{ orgSlug: string }>;
}

export default async function OrgSettingsPage({ params }: PageProps) {
    const { orgSlug } = await params;

    let ctx;
    try {
        ctx = await getOrgCtx({ orgSlug });
    } catch {
        notFound();
    }

    const t = await getTranslations('org.settings');

    // An audit firm keeps no AI features (Infleqt Audit 0d, 1a): its settings
    // page reads none of the agent switches, whose routes the edition refuses,
    // and shows the firm itself.
    const audit = ctx.edition === 'AUDIT';
    // The firm's three request fields (4Ug): every member who sees the firm reads them.
    const requestFields = audit ? await getFirmRequestFields(ctx) : null;
    const [switches, turnCaps] = audit
        ? [null, null]
        : await Promise.all([getOrgAgentSwitches(ctx), getOrgAgentTurnCaps(ctx)]);
    // Both gates on the server; nothing about the opt-out list reaches the client.
    const showEvaluations = !audit && evalsCardVisible({
        orgSlug: ctx.orgSlug,
        orgRole: ctx.orgRole,
        hiddenIn: env.EVALS_CARD_HIDDEN_ORG_SLUGS,
    });

    // Read only where the card shows: the switch state is not the reader's.
    const evalSwitches = showEvaluations ? await getEvalNightlySwitches(ctx) : null;
    const { formatDateTime } = await getDateFormatters();

    return (
        <div className="space-y-section" data-testid="org-settings-page">
            <div>
                <Heading level={1}>{t('heading')}</Heading>
                <OrgSettingsIntro />
            </div>
            {audit ? (
                <>
                    <FirmDetailsCard orgSlug={ctx.orgSlug} />
                    {requestFields && <FirmRequestFieldsCard initial={JSON.parse(JSON.stringify(requestFields))} />}
                </>
            ) : (
                <OrgAgentSwitchesSection
                    initial={JSON.parse(JSON.stringify(switches))}
                    turnCaps={JSON.parse(JSON.stringify(turnCaps))}
                />
            )}
            {evalSwitches && <OrgEvaluationsCard switches={evalSwitches} formatDateTime={(iso) => formatDateTime(iso)} />}
        </div>
    );
}
