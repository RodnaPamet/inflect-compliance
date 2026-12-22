'use client';

/**
 * Add a person to an account, or change a person (Inflect Business P03.2b).
 *
 * Adding creates the contact and links it to the account in one request,
 * with their role at the company. Changing takes the name, how to reach
 * them and who may see them, sent with the version the page read, so a
 * change made meanwhile is refused with the server's sentence rather than
 * overwritten; an emptied address or number is sent as `null`: removed, not
 * ignored. Addresses and numbers are kept encrypted and are never searched
 * by part. One form for both, so the pages carry one save action, not two.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend, type CrmPersonRow, type CrmVisibilityLockValue, type CrmVisibilityValue } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';

type EditedPerson = Pick<CrmPersonRow, 'id' | 'fullName' | 'emailAddress' | 'phoneNumber' | 'visibility' | 'version'>;

const orNull = (v: string): string | null => (v.trim() ? v.trim() : null);

/** The PATCH body for what changed, or null when nothing did. */
export function personChanges(
    person: Omit<EditedPerson, 'id'>,
    next: { fullName: string; email: string; phone: string; visibility: CrmVisibilityValue },
): Record<string, unknown> | null {
    const body: Record<string, unknown> = {};
    const fullName = next.fullName.trim();
    const email = next.email.trim();
    const phone = next.phone.trim();
    if (fullName !== person.fullName) body.fullName = fullName;
    if (email !== (person.emailAddress ?? '')) body.email = email || null;
    if (phone !== (person.phoneNumber ?? '')) body.phone = phone || null;
    if (next.visibility !== person.visibility) body.visibility = next.visibility;
    return Object.keys(body).length === 0 ? null : { version: person.version, ...body };
}

type Target =
    /** Change this person. */
    | {
          person: EditedPerson;
          /** Why who sees them cannot be changed here, as the server decides it. */
          visibilityLock: CrmVisibilityLockValue | null;
          accountId?: never;
      }
    /** Add a new person to this account. */
    | { person?: never; visibilityLock?: never; accountId: string };

export function PersonFormModal({
    open,
    onClose,
    onDone,
    ...target
}: Target & {
    open: boolean;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const person = target.person;
    const editing = person !== undefined;
    const lock = target.visibilityLock ?? null;
    const prefix = editing ? 'crm-person-edit' : 'crm-person-new';
    const [fullName, setFullName] = useState('');
    const [role, setRole] = useState('');
    const [email, setEmail] = useState('');
    const [phone, setPhone] = useState('');
    const [visibility, setVisibility] = useState<CrmVisibilityValue>('TEAM');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    // Each opening starts afresh: from the person as the page last read
    // them, or from an empty form.
    if (open && !wasOpen) {
        setWasOpen(true);
        setFullName(person?.fullName ?? '');
        setRole('');
        setEmail(person?.emailAddress ?? '');
        setPhone(person?.phoneNumber ?? '');
        setVisibility(person?.visibility ?? 'TEAM');
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const visibilityOptions: ComboboxOption[] = (['TEAM', 'PRIVATE'] as const).map((v) => ({
        value: v,
        label: t(`crm.common.visibility.${v}`),
    }));

    async function save() {
        if (!fullName.trim()) {
            setError(t('crm.people.new.needName'));
            return;
        }
        let request: { url: string; method: 'POST' | 'PATCH'; body: Record<string, unknown>; failed: string };
        if (person) {
            const body = personChanges(person, { fullName, email, phone, visibility });
            if (!body) {
                onClose();
                return;
            }
            request = { url: `/crm/people/${person.id}`, method: 'PATCH', body, failed: t('crm.people.edit.failed') };
        } else {
            request = {
                url: '/crm/people',
                method: 'POST',
                body: { fullName: fullName.trim(), role: orNull(role), email: orNull(email), phone: orNull(phone), accountId: target.accountId },
                failed: t('crm.people.new.failed'),
            };
        }
        setSaving(true);
        setError(null);
        const result = await crmSend(apiUrl(request.url), request.method, request.body, request.failed);
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onDone();
    }

    const title = editing ? t('crm.people.edit.title') : t('crm.people.new.title');
    const description = editing ? undefined : t('crm.people.new.description');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                    <FormField label={t('crm.people.field.fullName')} required>
                        <Input id={`${prefix}-name`} value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={300} />
                    </FormField>
                    {editing ? (
                        <FormField label={t('crm.common.visibilityLabel')} description={lock ? t(`crm.common.visibilityLock.${lock}`) : t('crm.common.visibilityHint')}>
                            <Combobox
                                hideSearch
                                id={`${prefix}-visibility`}
                                options={visibilityOptions}
                                selected={visibilityOptions.find((o) => o.value === visibility) ?? null}
                                setSelected={(o) => o && setVisibility(o.value as CrmVisibilityValue)}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full', disabled: lock !== null }}
                                caret
                            />
                        </FormField>
                    ) : (
                        <FormField label={t('crm.people.field.role')}>
                            <Input id={`${prefix}-role`} value={role} onChange={(e) => setRole(e.target.value)} maxLength={300} />
                        </FormField>
                    )}
                    <FormField label={t('crm.leads.field.email')}>
                        <Input id={`${prefix}-email`} type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} />
                    </FormField>
                    <FormField label={t('crm.leads.field.phone')}>
                        <Input id={`${prefix}-phone`} type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={64} />
                    </FormField>
                </div>
                {error && (
                    <p className="mt-default text-sm text-content-error" role="alert">
                        {error}
                    </p>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id={`${prefix}-save`}>
                        {editing ? t('crm.people.edit.save') : t('crm.people.new.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
