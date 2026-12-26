'use client';

/**
 * A section's sign-off (Islestone module A33c; Islestone's `SignOffBlock.tsx`, its owner
 * decisions 470 to 472, same licensor): who is named, whether the section is ready, and
 * the act itself for the named signer. The starter or an administrator names another
 * signer while it is unsigned. Every control follows the read's `viewer`.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Heading } from '@inflect/ui/components/ui/typography';
import { memberLabel, useMembersOf } from '@/components/pm/work-items/data/use-work-config';
import type { ChecklistRecordData, ChecklistRecordSectionData } from '@/lib/pm/checklists/record-types';

import { useChecklistRecordWrites, recordRefusal } from '../data/use-checklist-record';

export function SignOffBlock({ record, section, position, nameOf }: { record: ChecklistRecordData; section: ChecklistRecordSectionData; position: number; nameOf: (userId: string | null) => string }) {
    const t = useTranslations('modules.pm.checklists.record');
    const toast = useToast();
    const writes = useChecklistRecordWrites();
    const [signing, setSigning] = useState(false);
    const [naming, setNaming] = useState(false);
    const [signerId, setSignerId] = useState<string | null>(null);
    const { members } = useMembersOf(record.projectId, naming);
    const options = useMemo<ComboboxOption[]>(() => members.map((m) => ({ value: m.id, label: memberLabel(m) ?? m.id })), [members]);
    const signOff = section.signOff;
    if (!signOff) return null;
    const started = record.status === 'STARTED';
    const mine = record.viewer.signs.includes(section.id);
    const signed = signOff.signedAt !== null;

    async function sign() {
        setSigning(true);
        try {
            await writes.sign(record.id, section.id);
            toast.success(t('signedDone', { section: section.title }));
        } catch (err) {
            toast.error(recordRefusal(err, t('signFailed')));
        } finally {
            setSigning(false);
        }
    }

    return (
        <div className="space-y-tight rounded-md border border-border-subtle p-default" data-testid="section-sign-off">
            <Heading level={3}>{t('signOffHeading')}</Heading>
            {signed ? (
                <p className="text-sm text-content-default">
                    {t('signedBy', { name: nameOf(signOff.signedByUserId), when: formatDateTime(signOff.signedAt!) })}
                    {signOff.carried ? ` ${t('signOffCarried')}` : ''}
                </p>
            ) : signOff.signerUserId === null ? (
                <p className="text-sm text-content-error">{t('noSigner')}</p>
            ) : (
                <p className="text-sm text-content-default">{signOff.ready ? t('signOffReadyFor', { name: nameOf(signOff.signerUserId) }) : t('signOffWaiting', { name: nameOf(signOff.signerUserId) })}</p>
            )}
            {started && !signed && mine && signOff.ready && (
                <div className="space-y-tight rounded-md bg-bg-muted p-default" role="status">
                    <p className="text-sm font-medium text-content-emphasis">{t('readyForYou')}</p>
                    <Button variant="primary" className="min-h-11 w-full sm:w-auto" text={t('signOffSection', { position })} loading={signing} onClick={() => void sign()} />
                </div>
            )}
            {started && !signed && mine && !signOff.ready && <p className="text-sm text-content-muted">{t('yoursNotReady')}</p>}
            {started && !signed && record.viewer.manage && (
                <Button
                    variant="secondary"
                    className="min-h-11"
                    text={signOff.signerUserId === null ? t('nameSigner') : t('changeSigner')}
                    aria-label={signOff.signerUserId === null ? t('nameSignerFor', { section: section.title }) : t('changeSignerOf', { section: section.title })}
                    onClick={() => {
                        setSignerId(signOff.signerUserId);
                        setNaming(true);
                    }}
                />
            )}
            <SettingsFormModal
                open={naming}
                onOpenChange={setNaming}
                title={t('nameSignerTitle', { section: section.title })}
                description={t('nameSignerBody')}
                submitLabel={t('nameSignerSubmit')}
                submitDisabled={!signerId}
                onSubmit={async () => {
                    if (!signerId) return t('signerRequired');
                    try {
                        await writes.nameSigner(record.id, section.id, signerId);
                        return null;
                    } catch (err) {
                        return recordRefusal(err, t('nameSignerFailed'));
                    }
                }}
            >
                <FormField label={t('signer')} required>
                    <Combobox id={`signer-${section.id}`} selected={options.find((o) => o.value === signerId) ?? null} setSelected={(o) => setSignerId(o?.value ?? null)} options={options} placeholder={t('pickSigner')} />
                </FormField>
            </SettingsFormModal>
        </div>
    );
}
