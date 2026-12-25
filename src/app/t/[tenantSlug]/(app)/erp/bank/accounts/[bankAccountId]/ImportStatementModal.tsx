'use client';

/**
 * Import a bank's statement file (Inflect Business P20.3c) in two steps. The
 * first asks the server what the file would record and writes nothing; the
 * second imports exactly what was checked. A changed field takes the check
 * back, so nothing is imported that was not looked at.
 *
 * One command id is kept while the import is the same, so an answer that
 * never arrived is asked for again rather than imported twice. Once an
 * import has been sent, changing what it holds makes it another import and
 * takes a new id.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import type { ErpBankProfileView } from '@/app-layer/usecases/erp/bank-accounts';
import { bankAmountText, bankProfilesPath, ERP_BANK_COLUMNS, statementFormData, statementMissing, type StatementForm } from '@/lib/erp/bank-ui';
import { newErpCommandId, type Wire } from '@/lib/erp/ledger-ui';
import { erpSendForm, type ErpSendResult } from '@/lib/erp/send-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { bringIntoView } from '../../bring-into-view';
import { DialogError } from '../../DialogError';
import type { BankReconciliationWire } from './BankAccountClient';
import { PreviewLinesTable, type StatementPreviewWire } from './BankAccountTables';
import { MappingProfileModal } from './MappingProfileModal';

export type BankProfileWire = Wire<ErpBankProfileView>;

export interface ImportedStatement {
    replayed: boolean;
    counts: { new: number; same: number; review: number };
}

const BLANK: StatementForm = { file: null, profileId: '', periodFrom: '', periodTo: '', opening: '', closing: '' };

export function ImportStatementModal({
    account,
    open,
    onClose,
    onDone,
}: {
    account: BankReconciliationWire['account'];
    open: boolean;
    onClose: () => void;
    onDone: (result: ImportedStatement) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [form, setForm] = useState<StatementForm>(BLANK);
    const [commandId, setCommandId] = useState(() => newErpCommandId('erp-statement'));
    const [sent, setSent] = useState(false);
    const [preview, setPreview] = useState<StatementPreviewWire | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [mapping, setMapping] = useState<{ profile: BankProfileWire | null } | null>(null);
    // The picker forgets the name it shows while the profile dialog replaces this one.
    const [pickerForgot, setPickerForgot] = useState(false);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setForm(BLANK);
        setCommandId(newErpCommandId('erp-statement'));
        setSent(false);
        setPreview(null);
        setError(null);
        setMapping(null);
        setPickerForgot(false);
    }
    if (!open && wasOpen) setWasOpen(false);

    const profiles = useTenantSWR<{ items: BankProfileWire[] }>(open ? bankProfilesPath(account.bookId) : null);
    const live = useMemo(() => (profiles.data?.items ?? []).filter((p) => p.status === 'ACTIVE'), [profiles.data]);
    const profileOptions: ComboboxOption[] = useMemo(() => live.map((p) => ({ value: p.id, label: p.label })), [live]);
    const profile = live.find((p) => p.id === form.profileId) ?? null;
    const money = (text: string) => bankAmountText(text, account.currency, locale);

    function change(patch: Partial<StatementForm>) {
        setForm((f) => ({ ...f, ...patch }));
        setPreview(null);
        setError(null);
        if (sent) {
            setCommandId(newErpCommandId('erp-statement'));
            setSent(false);
        }
    }

    function openMapping(which: BankProfileWire | null) {
        setPickerForgot(true);
        setMapping({ profile: which });
    }

    function refusalText(result: Extract<ErpSendResult<unknown>, { ok: false }>): string {
        const d = result.details;
        if (result.reason === 'ERP_BANK_STATEMENT_UNBALANCED' && typeof d?.difference === 'string') {
            return `${result.message} ${t('erp.bank.import.unbalanced', { expected: money(String(d.expectedClosing)), stated: money(String(d.statedClosing)), difference: money(d.difference) })}`;
        }
        const named = ERP_BANK_COLUMNS.find((c) => c === d?.column);
        const column = named ? t(`erp.bank.column.${named}`) : null;
        if (result.reason?.startsWith('ERP_BANK_FILE_') && typeof d?.line === 'number') {
            return `${result.message} ${column ? t('erp.bank.import.atLineColumn', { line: d.line, column }) : t('erp.bank.import.atLine', { line: d.line })}`;
        }
        return column ? `${result.message} ${t('erp.bank.import.atColumn', { column })}` : result.message;
    }

    async function send(asPreview: boolean) {
        const missing = statementMissing(form);
        if (missing) {
            setError(t(`erp.bank.import.need.${missing}`));
            return;
        }
        setBusy(true);
        setError(null);
        const url = apiUrl(`/erp/bank-accounts/${account.id}/statements`);
        const data = statementFormData(form, commandId, asPreview);
        const failed = t('erp.bank.import.failed');
        if (asPreview) {
            const result = await erpSendForm<StatementPreviewWire>(url, data, failed);
            if (result.ok) setPreview(result.body);
            else setError(refusalText(result));
        } else {
            setSent(true);
            const result = await erpSendForm<ImportedStatement>(url, data, failed);
            if (result.ok) {
                setBusy(false);
                onDone({ replayed: result.body.replayed, counts: result.body.counts });
                return;
            }
            setError(refusalText(result));
        }
        setBusy(false);
    }

    const title = t('erp.bank.import.title');
    const description = t('erp.bank.import.description');
    return (
        <>
            <Modal
                showModal={open && mapping === null}
                setShowModal={(next) => {
                    if (!next && !busy) onClose();
                }}
                title={title}
                description={description}
            >
                <Modal.Header title={title} description={description} />
                <Modal.Body>
                    <div className="space-y-default">
                        <FormField label={t('erp.bank.import.file')} description={form.file && pickerForgot ? t('erp.bank.import.chosen', { name: form.file.name }) : undefined} required>
                            <FilePicker
                                inputId="erp-bank-import-file"
                                accept=".csv,.txt,.tsv,text/csv,text/plain,text/tab-separated-values"
                                onFileChange={(file) => {
                                    setPickerForgot(false);
                                    change({ file });
                                }}
                                chooseLabel={t('erp.bank.import.choose')}
                                disabled={busy}
                            />
                        </FormField>
                        <div className="space-y-tight">
                            <FormField
                                label={t('erp.bank.import.profile')}
                                description={profiles.data && live.length === 0 ? t('erp.bank.import.profilesHint') : t('erp.bank.import.profileDesc')}
                                required
                            >
                                <Combobox
                                    id="erp-bank-import-profile"
                                    options={profiles.isLoading ? undefined : profileOptions}
                                    selected={profileOptions.find((o) => o.value === form.profileId) ?? null}
                                    setSelected={(o) => change({ profileId: o?.value ?? '' })}
                                    matchTriggerWidth
                                    buttonProps={{ className: 'w-full' }}
                                    caret
                                />
                            </FormField>
                            <div className="flex flex-wrap gap-tight">
                                <Button variant="ghost" size="sm" onClick={() => openMapping(null)} disabled={busy} id="erp-bank-import-new-profile">
                                    {t('erp.bank.import.newProfile')}
                                </Button>
                                {profile && (
                                    <Button variant="ghost" size="sm" onClick={() => openMapping(profile)} disabled={busy} id="erp-bank-import-edit-profile">
                                        {t('erp.bank.import.editProfile')}
                                    </Button>
                                )}
                            </div>
                        </div>
                        <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                            <FormField label={t('erp.bank.import.periodFrom')} required>
                                <DatePicker
                                    id="erp-bank-import-from"
                                    className="w-full"
                                    align="start"
                                    value={parseYMD(form.periodFrom)}
                                    onChange={(next) => change({ periodFrom: toYMD(next) ?? '' })}
                                />
                            </FormField>
                            <FormField label={t('erp.bank.import.periodTo')} required>
                                <DatePicker
                                    id="erp-bank-import-to"
                                    className="w-full"
                                    align="start"
                                    value={parseYMD(form.periodTo)}
                                    onChange={(next) => change({ periodTo: toYMD(next) ?? '' })}
                                />
                            </FormField>
                            <FormField label={t('erp.bank.import.opening', { currency: account.currency })} required>
                                <Input id="erp-bank-import-opening" autoComplete="off" maxLength={24} value={form.opening} onChange={(e) => change({ opening: e.target.value })} />
                            </FormField>
                            <FormField label={t('erp.bank.import.closing', { currency: account.currency })} required>
                                <Input id="erp-bank-import-closing" autoComplete="off" maxLength={24} value={form.closing} onChange={(e) => change({ closing: e.target.value })} />
                            </FormField>
                        </div>
                        {preview && (
                            <div className="space-y-compact" id="erp-bank-import-preview" aria-live="polite" ref={bringIntoView}>
                                <p className="text-sm text-content-default">
                                    {t('erp.bank.import.counts', { count: preview.lineCount, new: preview.counts.new, same: preview.counts.same, review: preview.counts.review })}
                                </p>
                                <PreviewLinesTable rows={preview.lines} currency={preview.currency} />
                                {preview.lineCount > preview.lines.length && (
                                    <p className="text-xs text-content-muted">{t('erp.bank.import.firstLines', { count: preview.lines.length })}</p>
                                )}
                            </div>
                        )}
                    </div>
                </Modal.Body>
                {error && <DialogError id="erp-bank-import-error">{error}</DialogError>}
                <Modal.Footer>
                    <Modal.Actions>
                        <Button variant="ghost" onClick={onClose} disabled={busy}>
                            {t('erp.bank.cancel')}
                        </Button>
                        <Button variant="primary" onClick={() => void send(preview === null)} disabled={busy} loading={busy} id="erp-bank-import-send">
                            {preview === null ? t('erp.bank.import.check') : t('erp.bank.import.confirm')}
                        </Button>
                    </Modal.Actions>
                </Modal.Footer>
            </Modal>
            <MappingProfileModal
                bookId={account.bookId}
                open={open && mapping !== null}
                profile={mapping?.profile ?? null}
                onClose={() => setMapping(null)}
                onSaved={(saved) => {
                    setMapping(null);
                    void profiles.mutate().then(() => change({ profileId: saved.id }));
                }}
                onStale={() => void profiles.mutate()}
            />
        </>
    );
}
