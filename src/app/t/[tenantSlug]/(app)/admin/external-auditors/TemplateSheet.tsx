'use client';

/**
 * The tenant's default for a new External auditor (#6044, auditor step 15b):
 * the areas, the scope and how many days a grant runs. Configuration only:
 * the invitation form starts from it, and nothing reads it for access.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { NumberStepper } from '@/components/ui/number-stepper';
import type { GrantTemplateArea } from '@/lib/external-audit/grant-template';

import { AreaMatrix, ScopeChoice } from './GrantFields';
import { fullAreaMatrix, type ScopeMode } from './grant-form';
import { refusalOf } from './refusal';

export interface TemplateValue {
    scopeMode: ScopeMode;
    expiryDays: number;
    areas: GrantTemplateArea[];
}

export function TemplateSheet({
    tenantSlug,
    template,
    onClose,
    onSaved,
}: {
    tenantSlug: string;
    template: TemplateValue;
    onClose: () => void;
    onSaved: (template: TemplateValue & { saved: boolean }) => void;
}) {
    const t = useTranslations('admin');
    const [areas, setAreas] = useState(() => fullAreaMatrix(template.areas));
    const [scopeMode, setScopeMode] = useState<ScopeMode>(template.scopeMode);
    const [expiryDays, setExpiryDays] = useState(template.expiryDays);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function save() {
        setSaving(true);
        setError(null);
        try {
            const res = await fetch(`/api/t/${tenantSlug}/admin/external-auditors/template`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ scopeMode, expiryDays, areas: areas.filter((a) => a.canView) }),
            });
            if (!res.ok) {
                setError(await refusalOf(res, t('externalAuditors.template.failed')));
                return;
            }
            onSaved((await res.json()) as TemplateValue & { saved: boolean });
        } catch {
            setError(t('externalAuditors.template.failed'));
        } finally {
            setSaving(false);
        }
    }

    return (
        <Sheet open onOpenChange={(v) => { if (!v && !saving) onClose(); }} size="md" title={t('externalAuditors.template.title')}>
            <Sheet.Header title={t('externalAuditors.template.title')} description={t('externalAuditors.template.description')} />
            <Sheet.Body>
                <div className="space-y-default" data-testid="external-auditor-template-sheet">
                    {error && (
                        <InlineNotice variant="error" icon={null}>
                            <span data-testid="external-auditor-template-error">{error}</span>
                        </InlineNotice>
                    )}
                    <FormField label={t('externalAuditors.form.areas')} description={t('externalAuditors.form.areasHint')}>
                        <AreaMatrix idPrefix="external-auditor-template" areas={areas} onChange={setAreas} />
                    </FormField>
                    <FormField label={t('externalAuditors.form.scope')}>
                        <ScopeChoice idPrefix="external-auditor-template" value={scopeMode} onChange={setScopeMode} />
                    </FormField>
                    <FormField label={t('externalAuditors.template.expiryDays')} description={t('externalAuditors.template.expiryDaysHint')}>
                        <NumberStepper
                            id="external-auditor-template-days"
                            value={expiryDays}
                            onChange={setExpiryDays}
                            min={1}
                            max={365}
                            step={1}
                        />
                    </FormField>
                    <div className="flex flex-wrap gap-tight">
                        <Button type="button" variant="secondary" size="sm" onClick={onClose} disabled={saving}>
                            {t('externalAuditors.cancel')}
                        </Button>
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => void save()}
                            disabled={saving}
                            loading={saving}
                            id="external-auditor-template-save"
                        >
                            {t('externalAuditors.template.save')}
                        </Button>
                    </div>
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
