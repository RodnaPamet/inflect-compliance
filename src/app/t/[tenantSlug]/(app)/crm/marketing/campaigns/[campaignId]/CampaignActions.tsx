'use client';

/**
 * A campaign's next steps (Inflect Business P09.2b), each offered as the
 * read's `can` says. The step that moves the campaign on (approve, submit,
 * freeze, start or resume, the first the person may take) is the one primary
 * button, its label naming it; every other step is secondary. Freezing,
 * starting, returning and cancelling ask first; the rest are one click.
 */
import { Button } from '@/components/ui/button';
import { useCrmT } from '../../../_shared/use-crm-ui';
import { headerStepsOf, type CampaignAskedStep, type CampaignDetailWire, type CampaignOneClickDecision, type HeaderStep } from '../../marketing-ui';

type Can = CampaignDetailWire['can'];

export function CampaignActions({
    can,
    editable,
    busy,
    onDecide,
    onAsk,
    onEdit,
    onArchive,
}: {
    can: Can;
    /** Whether the person may rename the campaign (a marketer, before it is archived). */
    editable: boolean;
    busy: CampaignOneClickDecision | null;
    onDecide: (step: CampaignOneClickDecision) => void;
    onAsk: (step: CampaignAskedStep) => void;
    onEdit: () => void;
    onArchive: () => void;
}) {
    const t = useCrmT();
    const { primary, others } = headerStepsOf(can);
    const take = (s: HeaderStep) => (s.kind === 'decide' ? onDecide(s.step) : onAsk(s.step));
    const idOf = (s: HeaderStep) => `crm-marketing-campaign-step-${s.step.toLowerCase()}`;
    if (!primary && others.length === 0 && !editable && !can.archive) return null;
    return (
        <div className="flex flex-wrap gap-compact" id="crm-marketing-campaign-actions">
            {editable && (
                <Button variant="secondary" onClick={onEdit} disabled={busy !== null} id="crm-marketing-campaign-edit">
                    {t('crm.marketing.campaign.edit')}
                </Button>
            )}
            {can.archive && (
                <Button variant="secondary" onClick={onArchive} disabled={busy !== null} id="crm-marketing-campaign-archive">
                    {t('crm.marketing.campaign.archive')}
                </Button>
            )}
            {others.map((s) => (
                <Button
                    key={s.step}
                    variant="secondary"
                    onClick={() => take(s)}
                    disabled={busy !== null}
                    loading={s.kind === 'decide' && busy === s.step}
                    id={idOf(s)}
                >
                    {t(`crm.marketing.campaign.step.${s.step}`)}
                </Button>
            ))}
            {primary && (
                <Button
                    variant="primary"
                    onClick={() => take(primary)}
                    disabled={busy !== null}
                    loading={primary.kind === 'decide' && busy === primary.step}
                    id={idOf(primary)}
                >
                    {t(`crm.marketing.campaign.step.${primary.step}`)}
                </Button>
            )}
        </div>
    );
}
