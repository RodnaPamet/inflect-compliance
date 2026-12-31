'use client';

/**
 * The PM module's settings → Firms (Islestone module 8.4h): the firms that the people of a
 * workspace come from, one record of each for all its projects, and who is from which. Made
 * here or while a guest is invited. One that is not worked with any more is retired and
 * keeps its name where it stands, so retiring asks no question: it can be brought back.
 */
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { useSWRConfig } from 'swr';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { AwayBadge } from '@/components/pm/work-items/badges';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend } from '@/lib/pm/data/api-client';
import { FIRM_NAME_MAX, type FirmPerson, type FirmRow, type FirmsData } from '@/lib/pm/firms/firm';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { RowAction, RowActions } from './RowActions';
import { refusalText } from './settings-data';
import { SettingsFormModal } from './SettingsFormModal';

const PATH = '/pm/firms';
const firmPath = (firmId: string) => `${PATH}/${encodeURIComponent(firmId)}`;
const personPath = (firmId: string, userId: string) => `${firmPath(firmId)}/people/${encodeURIComponent(userId)}`;

type Editing = { mode: 'create' } | { mode: 'rename'; firm: FirmRow };

/** The names a row says before it says how many more. */
const NAMES_SHOWN = 4;

export function FirmsSettings({ back }: { back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.firms');
    const tCommon = useTranslations('modules.pm.settings.common');
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const { data, error, isLoading } = useTenantSWR<FirmsData>(PATH);
    const [editing, setEditing] = useState<Editing | null>(null);
    const [name, setName] = useState('');
    const [peopleOf, setPeopleOf] = useState<string | null>(null);
    const mayManage = data?.mayManage ?? false;

    /** Every write answers with the page as it stands. */
    const kept = (firms: FirmsData) => mutate(apiUrl(PATH), firms, { revalidate: false });
    /** One act of a row or of the people's list: done and shown, or its refusal said. */
    const act = async (method: 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<boolean> => {
        try {
            await kept(await pmSend<FirmsData>(method, apiUrl(path), body));
            return true;
        } catch (err) {
            toast.error(refusalText(err, tCommon('failed')));
            await mutate(apiUrl(PATH));
            return false;
        }
    };

    const columns = useMemo(
        () => {
            const nameOf = (p: FirmPerson) => p.name ?? t('people.someone');
            const named = (people: readonly FirmPerson[]) => {
                const first = people.slice(0, NAMES_SHOWN).map(nameOf).join(', ');
                return people.length > NAMES_SHOWN ? t('people.andMore', { names: first, count: people.length - NAMES_SHOWN }) : first;
            };
            return createColumns<FirmRow>([
                {
                    id: 'name',
                    header: t('col.name'),
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-tight">
                            <span className="text-content-emphasis wrap-anywhere">{row.original.name}</span>
                            {row.original.retired && (
                                <StatusBadge variant="neutral" icon={null} size="sm">
                                    {t('retired')}
                                </StatusBadge>
                            )}
                        </span>
                    ),
                },
                { id: 'people', header: t('col.people'), cell: ({ row }) => <span className="wrap-anywhere">{row.original.people.length > 0 ? named(row.original.people) : t('people.none')}</span> },
                ...(mayManage
                    ? [
                          {
                              id: 'actions',
                              header: tCommon('actions'),
                              cell: ({ row }: { row: { original: FirmRow } }) => {
                                  const firm = row.original;
                                  const { name: called, retired } = firm;
                                  return (
                                      <RowActions>
                                          <RowAction label={t('people.action')} named={t('people.named', { name: called })} onClick={() => setPeopleOf(firm.id)} />
                                          <RowAction
                                              label={tCommon('rename')}
                                              named={tCommon('renameNamed', { name: called })}
                                              onClick={() => {
                                                  setName(called);
                                                  setEditing({ mode: 'rename', firm });
                                              }}
                                          />
                                          <RowAction
                                              label={t(retired ? 'bringBack.action' : 'retire.action')}
                                              named={t(retired ? 'bringBack.named' : 'retire.named', { name: called })}
                                              onClick={() => void act('PATCH', firmPath(firm.id), { retired: !retired }).then((done) => done && toast.success(t(retired ? 'bringBack.done' : 'retire.done', { name: called })))}
                                          />
                                      </RowActions>
                                  );
                              },
                          },
                      ]
                    : []),
            ]);
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `act` is made anew on every render and reads nothing that changes.
        [t, tCommon, mayManage],
    );

    const submit = async (): Promise<string | null> => {
        const value = name.trim();
        if (!value) return tCommon('nameRequired');
        try {
            if (editing?.mode === 'rename') await kept(await pmSend<FirmsData>('PATCH', apiUrl(firmPath(editing.firm.id)), { name: value }));
            else await kept((await pmSend<{ firms: FirmsData }>('POST', apiUrl(PATH), { name: value })).firms);
            return null;
        } catch (err) {
            return refusalText(err, tCommon('failed'));
        }
    };
    const shown = data?.firms.find((f) => f.id === peopleOf);

    return (
        <EntityListPage<FirmRow>
            header={{
                title: t('title'),
                description: t('description'),
                back,
                actions: mayManage ? (
                    <Button
                        variant="primary"
                        icon={<Plus className="size-4" aria-hidden />}
                        text={t('create.action')}
                        onClick={() => {
                            setName('');
                            setEditing({ mode: 'create' });
                        }}
                    />
                ) : undefined,
            }}
            table={{
                data: data?.firms ?? [],
                columns,
                loading: isLoading,
                error: error && !data ? tCommon('loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: t('empty'),
                resourceName: (plural: boolean) => t(plural ? 'resourcePlural' : 'resource'),
                'data-testid': 'pm-settings-firms-table',
            }}
        >
            <SettingsFormModal
                open={editing !== null}
                onOpenChange={(open) => !open && setEditing(null)}
                title={t(editing?.mode === 'rename' ? 'renameTitle' : 'create.title')}
                description={editing?.mode === 'rename' ? t('renameSays') : undefined}
                submitLabel={editing?.mode === 'rename' ? tCommon('save') : t('create.submit')}
                onSubmit={submit}
            >
                <FormField label={tCommon('name')} required>
                    <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={FIRM_NAME_MAX} />
                </FormField>
            </SettingsFormModal>
            {shown && data && (
                <PeopleDialog
                    firm={shown}
                    without={data.without}
                    onClose={() => setPeopleOf(null)}
                    onPut={(userId) => act('PUT', personPath(shown.id, userId))}
                    onTakeOut={(userId) => act('DELETE', personPath(shown.id, userId))}
                />
            )}
        </EntityListPage>
    );
}

/** Who is from one firm. Only somebody who is from none is offered: whoever moves is taken out of the other first, and so nobody is moved by a slip. */
function PeopleDialog({ firm, without, onClose, onPut, onTakeOut }: { firm: FirmRow; without: readonly FirmPerson[]; onClose: () => void; onPut: (userId: string) => Promise<boolean>; onTakeOut: (userId: string) => Promise<boolean> }) {
    const tPeople = useTranslations('modules.pm.firms.people');
    const [busy, setBusy] = useState(false);
    const nameOf = (p: FirmPerson) => p.name ?? tPeople('someone');
    const during = async (work: Promise<boolean>) => {
        setBusy(true);
        await work;
        setBusy(false);
    };
    const options: ComboboxOption[] = without.map((p) => ({ value: p.userId, label: p.isGuest ? tPeople('guest', { name: nameOf(p) }) : nameOf(p) }));
    return (
        <Modal showModal setShowModal={(open) => !(typeof open === 'function' ? open(true) : open) && onClose()} title={tPeople('title', { name: firm.name })} onClose={onClose}>
            <Modal.Header title={tPeople('title', { name: firm.name })} description={tPeople('says')} />
            <Modal.Body>
                <div className="space-y-default">
                    {firm.people.length > 0 ? (
                        <ul aria-label={tPeople('title', { name: firm.name })} className="divide-y divide-border-subtle rounded-md border border-border-subtle">
                            {firm.people.map((p) => (
                                <li key={p.userId} className="flex items-center justify-between gap-tight p-tight text-sm">
                                    <span className="flex min-w-0 flex-wrap items-center gap-tight wrap-anywhere">
                                        {p.isGuest ? tPeople('guest', { name: nameOf(p) }) : nameOf(p)}
                                        <AwayBadge away={p.away} />
                                    </span>
                                    <Button type="button" variant="ghost" size="sm" text={tPeople('takeOut')} aria-label={tPeople('takeOutNamed', { name: nameOf(p) })} disabled={busy} onClick={() => void during(onTakeOut(p.userId))} />
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="text-sm text-content-muted">{tPeople('none')}</p>
                    )}
                    {firm.retired ? (
                        <p className="text-sm text-content-muted">{tPeople('retiredSays')}</p>
                    ) : (
                        <FormField label={tPeople('add')} description={options.length === 0 ? tPeople('everybody') : undefined}>
                            <Combobox selected={null} setSelected={(o) => o && void during(onPut(o.value))} options={options} placeholder={tPeople('choose')} disabled={busy || options.length === 0} buttonProps={{ 'aria-label': `${tPeople('add')}: ${tPeople('choose')}` }} caret matchTriggerWidth />
                        </FormField>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button type="button" variant="secondary" text={tPeople('finished')} onClick={onClose} />
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
