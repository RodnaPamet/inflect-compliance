'use client';
/**
 * A client user's email settings (Infleqt Audit 3e part 2, #6240; owner
 * decisions 73 to 76): one switch, the Monday summary, which is the only client
 * email its reader can turn off. Opened from the requests page's header; the
 * setting is read when the dialog opens and saved on each flip.
 */
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Label } from '@/components/ui/label';
import { Modal } from '@/components/ui/modal';
import { Switch } from '@/components/ui/switch';

interface Settings {
    weeklySummary: boolean;
}

function isSettings(b: unknown): b is Settings {
    return !!b && typeof b === 'object' && typeof (b as Settings).weeklySummary === 'boolean';
}

export function clientEmailSettingsUrl(tenantSlug: string): string {
    return `/api/t/${encodeURIComponent(tenantSlug)}/client/notification-settings`;
}

export function ClientEmailSettings({ tenantSlug }: { tenantSlug: string }) {
    const t = useTranslations('clientRequests.emailSettings');
    const url = clientEmailSettingsUrl(tenantSlug);
    const [open, setOpen] = useState(false);
    const [settings, setSettings] = useState<Settings | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [saveFailed, setSaveFailed] = useState(false);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!open) return;
        let live = true;
        fetch(url, { credentials: 'same-origin' })
            .then((r) => (r.ok ? r.json() : null))
            .then((b: unknown) => {
                if (!live) return;
                if (isSettings(b)) setSettings(b);
                else setLoadFailed(true);
            })
            .catch(() => { if (live) setLoadFailed(true); });
        return () => { live = false; };
    }, [open, url]);

    async function flip(weeklySummary: boolean) {
        setBusy(true);
        setSaveFailed(false);
        try {
            const res = await fetch(url, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ weeklySummary }),
            });
            const body: unknown = await res.json().catch(() => null);
            if (!res.ok || !isSettings(body)) throw new Error(String(res.status));
            setSettings(body);
        } catch {
            setSaveFailed(true);
        } finally {
            setBusy(false);
        }
    }

    return (
        <>
            <Button variant="secondary" size="sm" id="client-email-settings-open" onClick={() => {
                // Each opening reads afresh, so an earlier failure is not shown again.
                setLoadFailed(false);
                setSaveFailed(false);
                setOpen(true);
            }}>
                {t('open')}
            </Button>
            {open && (
                <Modal showModal setShowModal={(o) => { if (!o) setOpen(false); }}>
                    <Modal.Header title={t('title')} />
                    <Modal.Body>
                        <div className="space-y-default">
                            <p className="text-sm text-content-muted">{t('intro')}</p>
                            {loadFailed ? (
                                <InlineNotice variant="error" icon={null}>{t('loadFailed')}</InlineNotice>
                            ) : (
                                <div className="space-y-tight">
                                    <p className="text-sm font-medium text-content-emphasis">{t('summaryLabel')}</p>
                                    <div className="flex flex-wrap items-center gap-compact">
                                        <Switch
                                            id="client-weekly-summary"
                                            checked={settings?.weeklySummary ?? false}
                                            disabled={busy || !settings}
                                            onCheckedChange={(on) => void flip(on)}
                                            aria-describedby="client-weekly-summary-hint"
                                        />
                                        <Label htmlFor="client-weekly-summary" className="min-w-0 text-content-default">
                                            {settings ? t(settings.weeklySummary ? 'on' : 'off') : t('summaryLabel')}
                                        </Label>
                                    </div>
                                    <p id="client-weekly-summary-hint" className="text-xs text-content-muted">{t('hint')}</p>
                                </div>
                            )}
                            {saveFailed && (
                                <InlineNotice variant="error" icon={null}>{t('saveFailed')}</InlineNotice>
                            )}
                        </div>
                    </Modal.Body>
                    <Modal.Footer>
                        <Modal.Actions>
                            <Button variant="secondary" size="sm" id="client-email-settings-close" onClick={() => setOpen(false)}>
                                {t('close')}
                            </Button>
                        </Modal.Actions>
                    </Modal.Footer>
                </Modal>
            )}
        </>
    );
}
