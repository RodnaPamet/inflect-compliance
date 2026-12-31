'use client';

/**
 * Whether one person may both prepare and approve a bank match (Inflect
 * Business P20; owner decision, 2026-12-22). A workspace starts at two people.
 * The save names the version on screen, so a page that no longer shows the
 * setting as it is is refused and read again. What one person decided alone
 * stays marked so, whichever way the setting moves later.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Heading } from '@/components/ui/typography';
import { apiGet } from '@/lib/api-client';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export interface BankMatchApproval {
    onePersonMayDecide: boolean;
    version: number;
}

const CHOICES = ['two', 'one'] as const;
type Choice = (typeof CHOICES)[number];
const choiceOf = (setting: BankMatchApproval): Choice => (setting.onePersonMayDecide ? 'one' : 'two');

export function BankMatchApprovalCard({ initial }: { initial: BankMatchApproval }) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [setting, setSetting] = useState(initial);
    const [choice, setChoice] = useState<Choice>(choiceOf(initial));
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState<{ variant: 'success' | 'warning' | 'error'; text: string } | null>(null);

    function show(next: BankMatchApproval) {
        setSetting(next);
        setChoice(choiceOf(next));
    }

    async function save() {
        setSaving(true);
        setNotice(null);
        const url = apiUrl('/admin/erp/bank-match-approval');
        const result = await erpSend<BankMatchApproval>(url, { onePersonMayDecide: choice === 'one', expectedVersion: setting.version }, t('erp.bankWork.approvalRule.saveFailed'), 'PUT');
        if (result.ok) {
            show(result.body);
            setNotice({ variant: 'success', text: t('erp.bankWork.approvalRule.saved') });
        } else if (result.reason === 'ERP_STALE_VERSION') {
            try {
                show(await apiGet<BankMatchApproval>(url));
                setNotice({ variant: 'warning', text: t('erp.bankWork.approvalRule.stale') });
            } catch {
                setNotice({ variant: 'error', text: t('erp.bankWork.approvalRule.saveFailed') });
            }
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
        setSaving(false);
    }

    return (
        <Card className="space-y-default" id="erp-bank-match-approval">
            <div className="space-y-tight">
                <Heading level={2} id="erp-bank-match-approval-heading">
                    {t('erp.bankWork.approvalRule.heading')}
                </Heading>
                <p className="text-sm text-content-muted">{t('erp.bankWork.approvalRule.body')}</p>
            </div>
            <RadioGroup value={choice} onValueChange={(v) => setChoice(v as Choice)} className="space-y-default" aria-labelledby="erp-bank-match-approval-heading">
                {CHOICES.map((value) => (
                    <div key={value} className="flex items-start gap-compact">
                        <RadioGroupItem value={value} id={`erp-bank-match-approval-${value}`} className="mt-1" />
                        <div className="space-y-tight">
                            <Label htmlFor={`erp-bank-match-approval-${value}`}>{t(`erp.bankWork.approvalRule.choice.${value}.label`)}</Label>
                            <p className="text-xs text-content-subtle">{t(`erp.bankWork.approvalRule.choice.${value}.hint`)}</p>
                        </div>
                    </div>
                ))}
            </RadioGroup>
            {notice && (
                <InlineNotice variant={notice.variant} id="erp-bank-match-approval-notice">
                    {notice.text}
                </InlineNotice>
            )}
            <div>
                <Button variant="secondary" onClick={() => void save()} disabled={saving || choice === choiceOf(setting)} loading={saving} id="erp-bank-match-approval-save">
                    {t('erp.bankWork.approvalRule.save')}
                </Button>
            </div>
        </Card>
    );
}
