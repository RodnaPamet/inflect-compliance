'use client';

/**
 * Who files with НАП (Inflect Business): the person or firm that holds the КЕП,
 * what they may file and until when. It takes names and document numbers only;
 * no PIN, password or key is ever asked for. The answer carries a code shown
 * once, which a second person uses to confirm the record.
 */
import { useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { CopyText } from '@/components/ui/copy-text';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { NAP_CREDENTIAL_KINDS, type NapCredentialKind } from '@/lib/erp/nap-credential';
import { addDays, authorityBody, NAP_AUTHORITIES_PATH, NAP_MAX_DAYS, NAP_SERVICES, type AuthorityField, type AuthorityForm } from '@/lib/erp/setup-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { DateField, PickField } from './fields';
import { useFieldRefusal } from './use-field-refusal';

const FIELDS: readonly AuthorityField[] = ['representativeRef', 'services', 'credentialKind', 'secretRef', 'delegationEvidenceRef', 'validFrom', 'validTo'];
const REFUSALS = {
    ERP_SECRET_REFUSED: 'erp.setup.refusal.ERP_SECRET_REFUSED',
    ERP_NAP_CREDENTIAL_NOT_ACCEPTED: 'erp.setup.refusal.ERP_NAP_CREDENTIAL_NOT_ACCEPTED',
    ERP_NAP_AUTHORITY_TOO_LONG: 'erp.setup.refusal.ERP_NAP_AUTHORITY_TOO_LONG',
} as const;

export function NapRequestModal({ taxpayerId, today, onClose, onSaved }: {
    taxpayerId: string;
    today: string;
    onClose: () => void;
    /** It was recorded: the page reads again while the code stays on screen. */
    onSaved: () => void;
}) {
    const t = useErpT();
    const [form, setForm] = useState<AuthorityForm>({
        representativeRef: '', services: ['VAT_RETURN', 'VIES_RETURN'], credentialKind: '', keptAt: '', delegationEvidenceRef: '', validFrom: today, validTo: addDays(today, NAP_MAX_DAYS),
    });
    const [code, setCode] = useState<string | null>(null);
    const field = useFieldRefusal('authority', FIELDS);
    const act = useDocAct('erp-nap', REFUSALS, { explain: field.explain });
    const change = (patch: Partial<AuthorityForm>) => {
        field.clear();
        setForm((current) => ({ ...current, ...patch }));
    };

    async function save() {
        if (code !== null) {
            onClose();
            return;
        }
        const built = authorityBody(form, taxpayerId, today);
        if (!built.ok) {
            act.setError(field.point(built.field));
            return;
        }
        const answer = await act.send<{ activationCode: string }>(NAP_AUTHORITIES_PATH, built.body);
        if (!answer) return;
        setCode(answer.activationCode);
        onSaved();
    }

    const text = (key: 'representativeRef' | 'delegationEvidenceRef' | 'keptAt', id: string, max: number) => (
        <FormField label={t(`erp.setup.authority.${key}`)} description={t(`erp.setup.authority.${key}Hint`)} error={field.errorOf(key === 'keptAt' ? 'secretRef' : key)} required>
            <Input id={id} value={form[key]} onChange={(e) => change({ [key]: e.target.value })} maxLength={max} autoComplete="off" />
        </FormField>
    );

    return (
        <ActModal
            id="erp-setup-nap"
            title={code === null ? t('erp.setup.authority.title') : t('erp.setup.authority.codeTitle')}
            description={code === null ? t('erp.setup.authority.formDescription') : t('erp.setup.authority.codeDescription')}
            confirm={code === null ? t('erp.setup.authority.confirm') : t('erp.setup.authority.codeSeen')}
            dismiss={code === null ? undefined : t('erp.setup.close')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            {code !== null ? (
                <InlineNotice variant="warning" title={t('erp.setup.authority.codeLabel')} id="erp-setup-nap-code">
                    <CopyText value={code} label={t('erp.setup.authority.copyCode')} successMessage={t('erp.setup.authority.codeCopied')} />
                    <p>{t('erp.setup.authority.codeOnce')}</p>
                </InlineNotice>
            ) : (
                <>
                    <InlineNotice variant="info">{t('erp.setup.authority.keepSecrets')}</InlineNotice>
                    {text('representativeRef', 'erp-setup-nap-who', 120)}
                    <div role="group" aria-labelledby="erp-setup-nap-services" className="space-y-compact">
                        <p id="erp-setup-nap-services" className="text-sm font-medium text-content-emphasis">
                            {t('erp.setup.authority.services')}
                        </p>
                        {NAP_SERVICES.map((service) => (
                            <label key={service} className="flex items-center gap-compact text-sm text-content-default">
                                <Checkbox
                                    id={`erp-setup-nap-service-${service}`}
                                    checked={form.services.includes(service)}
                                    onCheckedChange={(on) => change({ services: on === true ? [...form.services, service] : form.services.filter((s) => s !== service) })}
                                />
                                {t(`erp.setup.napService.${service}`)}
                            </label>
                        ))}
                        {field.errorOf('services') && <p className="text-sm text-content-error">{field.errorOf('services')}</p>}
                    </div>
                    <PickField
                        id="erp-setup-nap-credential"
                        label={t('erp.setup.authority.credentialKind')}
                        description={t('erp.setup.authority.credentialKindHint')}
                        error={field.errorOf('credentialKind')}
                        options={NAP_CREDENTIAL_KINDS.map((kind) => ({ value: kind, label: t(`erp.setup.napCredential.${kind}`) }))}
                        value={form.credentialKind}
                        onChange={(kind) => change({ credentialKind: kind as NapCredentialKind })}
                    />
                    {text('delegationEvidenceRef', 'erp-setup-nap-proof', 120)}
                    {text('keptAt', 'erp-setup-nap-kept', 200)}
                    <DateField id="erp-setup-nap-from" label={t('erp.setup.authority.validFrom')} error={field.errorOf('validFrom')} value={form.validFrom} onChange={(validFrom) => change({ validFrom })} />
                    <DateField
                        id="erp-setup-nap-to"
                        label={t('erp.setup.authority.validTo')}
                        description={t('erp.setup.authority.validToHint')}
                        error={field.errorOf('validTo')}
                        value={form.validTo}
                        onChange={(validTo) => change({ validTo })}
                    />
                </>
            )}
        </ActModal>
    );
}
