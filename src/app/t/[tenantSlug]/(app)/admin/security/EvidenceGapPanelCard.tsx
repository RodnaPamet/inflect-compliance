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

/**
 * THE EVIDENCE-GAP PANEL SWITCH (`TenantSecuritySettings.evidenceGapPanelEnabled`,
 * owner decision 2026-12-18). Off by default. On, the framework Coverage tab
 * shows admins the controls that hold current evidence today and none in 30
 * days; off, the panel renders nothing and nothing is computed.
 *
 * Written through the security-settings patch, so the server audits it with
 * both values. The switch shows what the SERVER answered, never what was
 * clicked: a refused save leaves it where it was.
 */
export function EvidenceGapPanelCard() {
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
            const body = (await res.json()) as { evidenceGapPanelEnabled?: boolean };
            setStored(body.evidenceGapPanelEnabled === true);
        } catch {
            setUnavailable(true);
        }
    }, [apiUrl]);

    // eslint-disable-next-line react-hooks/set-state-in-effect
    useEffect(() => { void load(); }, [load]);

    async function toggle(next: boolean) {
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(apiUrl('/admin/security-settings'), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ evidenceGapPanelEnabled: next }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(apiErrorMessage(body, t('security.evidenceGapPanel.saveFailed')));
                return;
            }
            setStored((body as { evidenceGapPanelEnabled?: boolean }).evidenceGapPanelEnabled === true);
        } catch {
            setError(t('security.evidenceGapPanel.saveFailed'));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Card data-testid="evidence-gap-panel-card">
            <div className="space-y-default">
                <div>
                    <Heading level={2} className="mb-1">{t('security.evidenceGapPanel.title')}</Heading>
                    <p className="text-sm text-content-muted">{t('security.evidenceGapPanel.description')}</p>
                </div>

                {unavailable ? (
                    <p className="text-sm text-content-muted">{t('security.evidenceGapPanel.unavailable')}</p>
                ) : stored === undefined ? null : (
                    <>
                        <div className="flex items-center gap-compact">
                            <Switch
                                id="evidence-gap-panel-switch"
                                checked={stored}
                                disabled={busy}
                                onCheckedChange={(on) => void toggle(on)}
                            />
                            <Label htmlFor="evidence-gap-panel-switch">{t('security.evidenceGapPanel.label')}</Label>
                        </div>
                        {error && <InlineNotice variant="error" icon={null}>{error}</InlineNotice>}
                    </>
                )}
            </div>
        </Card>
    );
}
