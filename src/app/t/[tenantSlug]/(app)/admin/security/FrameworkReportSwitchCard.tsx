'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Heading } from '@/components/ui/typography';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { apiErrorMessage } from '@/lib/api-error';

/** The setting each card writes, and the ids on it. */
const REPORTS = {
    evidenceGapPanel: { setting: 'evidenceGapPanelEnabled', id: 'evidence-gap-panel' },
    coverageHistory: { setting: 'coverageHistoryEnabled', id: 'coverage-history' },
} as const;

/**
 * THE SWITCH OF ONE FRAMEWORK REPORT, each a panel on the framework Coverage
 * tab and off by default: the evidence-gap panel (owner decision 2026-12-18)
 * and coverage on two dates (2026-12-31). Off, the panel renders nothing and
 * nothing is worked out.
 *
 * Written through the security-settings patch, so the server audits it with
 * both values. The switch shows what the SERVER answered, never what was
 * clicked: a refused save leaves it where it was.
 */
export function FrameworkReportSwitchCard({ report }: { report: keyof typeof REPORTS }) {
    const { setting, id } = REPORTS[report];
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();

    /** `undefined` = not loaded. */
    const [stored, setStored] = useState<boolean | undefined>(undefined);
    const [unavailable, setUnavailable] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => {
        try {
            const res = await fetch(apiUrl('/admin/security-settings'));
            if (!res.ok) { setUnavailable(true); return; }
            const body = (await res.json()) as Record<string, unknown>;
            setStored(body[setting] === true);
        } catch {
            setUnavailable(true);
        }
    }, [apiUrl, setting]);

    // eslint-disable-next-line react-hooks/set-state-in-effect
    useEffect(() => { void load(); }, [load]);

    async function toggle(next: boolean) {
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(apiUrl('/admin/security-settings'), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ [setting]: next }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(apiErrorMessage(body, t(`security.${report}.saveFailed`)));
                return;
            }
            setStored((body as Record<string, unknown>)[setting] === true);
        } catch {
            setError(t(`security.${report}.saveFailed`));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Card data-testid={`${id}-card`}>
            <div className="space-y-default">
                <div>
                    <Heading level={2} className="mb-1">{t(`security.${report}.title`)}</Heading>
                    <p className="text-sm text-content-muted">{t(`security.${report}.description`)}</p>
                </div>

                {unavailable ? (
                    <p className="text-sm text-content-muted">{t(`security.${report}.unavailable`)}</p>
                ) : stored === undefined ? null : (
                    <>
                        <div className="flex items-center gap-compact">
                            <Switch
                                id={`${id}-switch`}
                                checked={stored}
                                disabled={busy}
                                onCheckedChange={(on) => void toggle(on)}
                            />
                            <Label htmlFor={`${id}-switch`}>{t(`security.${report}.label`)}</Label>
                        </div>
                        {error && <InlineNotice variant="error" icon={null}>{error}</InlineNotice>}
                    </>
                )}
            </div>
        </Card>
    );
}
