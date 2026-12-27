'use client';

/**
 * The PM module's settings → Intake, blocked senders (Islestone module A9c;
 * Islestone's `IntakeBlockedSenders.tsx`, sub-phase 2.6c, same licensor; its
 * owner decision 92): addresses a project, or the whole workspace, takes no
 * intake from. A block is kept only as the address's keyed hash, so the list
 * shows where, when and by whom an address was blocked, and a manager finds an
 * address's blocks by typing it (sent in a POST body, never in a URL).
 * Unblocking goes through the undo toast (`use-undo-delete.ts`).
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { INTAKE_PATHS, intakeRefusal, useBlockedSenders, useIntakeApi } from '@/components/pm/intake/data/intake-data';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { takeBackRemoval } from '@/components/ui/hooks/use-toast-with-undo';
import { Input } from '@/components/ui/input';
import type { IntakeBlockedSenderView, ProjectIntakeSettings } from '@/lib/pm/intake/types';

import { useUndoDelete, withoutRow } from './use-undo-delete';

const WORKSPACE = '__workspace__';

export function IntakeBlockedSenders({ projects }: { projects: ProjectIntakeSettings[] }) {
    const t = useTranslations('modules.pm.settings.intake.blocked');
    const toast = useToast();
    const { send } = useIntakeApi();
    const undoDelete = useUndoDelete();
    const { members, byId } = useMembers();
    const { data: rows, error } = useBlockedSenders();
    const [email, setEmail] = useState('');
    const [scope, setScope] = useState<string>(WORKSPACE);
    const [found, setFound] = useState<{ email: string; rows: IntakeBlockedSenderView[] } | null>(null);
    const projectName = new Map(projects.map((p) => [p.projectId, `${p.projectName} (${p.keyPrefix})`]));
    const scopeOptions = [{ value: WORKSPACE, label: t('workspace') }, ...projects.map((p) => ({ value: p.projectId, label: `${p.projectName} (${p.keyPrefix})` }))];
    const scopeLabel = (r: IntakeBlockedSenderView) => (r.projectId ? (projectName.get(r.projectId) ?? t('unknownProject')) : t('workspace'));
    const address = email.trim();

    const block = async () => {
        try {
            const row = await send<IntakeBlockedSenderView>('POST', INTAKE_PATHS.blockedSenders, { email: address, projectId: scope === WORKSPACE ? null : scope });
            // Unblocked a moment ago: the server answered with that row, which the list names without its address.
            takeBackRemoval(INTAKE_PATHS.blockedSender(row.id));
            setEmail('');
            setFound(null);
            toast.success(t('blockedToast'));
        } catch (err) {
            toast.error(intakeRefusal(err, t('failed')));
        }
    };
    const find = async () => {
        try {
            setFound({ email: address, rows: await send<IntakeBlockedSenderView[]>('POST', INTAKE_PATHS.findBlockedSender, { email: address }) });
        } catch (err) {
            toast.error(intakeRefusal(err, t('failed')));
        }
    };
    const unblock = (r: IntakeBlockedSenderView) => {
        // The found rows are this component's own: an undo or a refusal brings the row back in the list below, which is the cache's.
        setFound(null);
        undoDelete<IntakeBlockedSenderView[]>({
            path: INTAKE_PATHS.blockedSenders,
            without: withoutRow(r.id),
            deletePath: INTAKE_PATHS.blockedSender(r.id),
            message: t('unblockedToast', { scope: scopeLabel(r) }),
        });
    };

    const list = (items: IntakeBlockedSenderView[], label: string) => (
        <ul className="divide-y divide-border-subtle" aria-label={label}>
            {items.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-tight py-tight text-sm">
                    <span>
                        <span className="text-content-emphasis">{scopeLabel(r)}</span>{' '}
                        <span className="text-xs text-content-muted">
                            {t('blockedOn', { date: formatDate(r.createdAt), who: memberLabel(byId.get(r.createdByUserId)) ?? (members.length === 0 ? '…' : t('formerMember')) })}
                        </span>
                    </span>
                    <Button variant="ghost" size="sm" text={t('unblock')} aria-label={t('unblockNamed', { scope: scopeLabel(r) })} onClick={() => unblock(r)} />
                </li>
            ))}
        </ul>
    );

    return (
        <section aria-labelledby="pm-intake-blocked-senders" className="space-y-default rounded-md border border-border-subtle p-default" data-testid="pm-intake-blocked-senders">
            <div className="space-y-tight">
                <Heading level={2} id="pm-intake-blocked-senders">
                    {t('title')}
                </Heading>
                <p className="text-sm text-content-muted">{t('description')}</p>
            </div>
            <div className="flex flex-wrap items-end gap-tight">
                <FormField label={t('address')} className="min-w-64 flex-1">
                    <Input id="pm-intake-blocked-address" type="email" autoComplete="off" maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} />
                </FormField>
                <FormField label={t('scope')} className="min-w-48">
                    <Combobox
                        id="pm-intake-blocked-scope"
                        selected={scopeOptions.find((o) => o.value === scope) ?? null}
                        setSelected={(o) => o && setScope(o.value)}
                        options={scopeOptions}
                        caret
                        buttonProps={{ 'aria-label': t('scope') }}
                    />
                </FormField>
                <Button variant="secondary" text={t('block')} onClick={() => void block()} disabled={!address} />
                <Button variant="ghost" text={t('find')} onClick={() => void find()} disabled={!address} />
            </div>
            {found && (
                <div className="space-y-tight" role="status">
                    <p className="text-sm text-content-default">{found.rows.length === 0 ? t('notBlocked', { email: found.email }) : t('foundCount', { email: found.email, count: found.rows.length })}</p>
                    {found.rows.length > 0 && list(found.rows, t('foundLabel'))}
                </div>
            )}
            {error && <p role="alert">{intakeRefusal(error, t('loadFailed'))}</p>}
            {rows && (rows.length === 0 ? <p className="text-sm text-content-muted">{t('none')}</p> : list(rows, t('listLabel')))}
        </section>
    );
}
