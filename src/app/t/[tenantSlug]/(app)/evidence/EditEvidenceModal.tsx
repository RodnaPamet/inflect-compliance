'use client';

/**
 * B5 — Evidence edit modal.
 *
 * Pre-B5 evidence rows could not be edited after creation through
 * the UI — the `updateEvidence` usecase + the
 * `PATCH /api/t/:slug/evidence/:id` route both existed but no
 * client surface called them.
 *
 * Mirrors the canonical modal-form shape (NewVendorModal +
 * NewAssetModal) — wraps the existing `<Modal>` shell with a
 * disabled-while-submitting fieldset and an unsaved-changes guard
 * on close.
 *
 * EP-3 — the singular control link became a many-to-many join. The
 * control field is now a `<Combobox multiple>` seeded from the
 * evidence's linked controls; on save the PUT body carries
 * `controlIds: string[]` (the usecase reconciles adds/removes).
 * Category is editable here too, and file-type evidence gains a
 * "Replace file" affordance.
 */
import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type Dispatch,
    type SetStateAction,
} from 'react';
import { useTranslations } from 'next-intl';
import { isEvidenceContentEditable } from '@/lib/evidence-content';
import { apiErrorMessage } from '@/lib/api-error';
import { extractMutationError } from '@/lib/mutations';
import { goesInPieces, sendInPieces } from '@/lib/upload/any-size';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { UserCombobox } from '@/components/ui/user-combobox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { EvidenceCategoryField, EvidenceDescriptionField } from './_form/EvidenceFormFields';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import {
    parseYMD,
    startOfUtcDay,
    toYMD,
} from '@/components/ui/date-picker/date-utils';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useContentText } from '@/lib/content-i18n/use-content-text';

interface ControlOption {
    id: string;
    name: string;
    code?: string | null;
    annexId?: string | null;
}

/** Shared shape passed into the modal to seed the edit form. */
export interface EditEvidenceInitial {
    id: string;
    title: string;
    /**
     * The evidence body. This is `Evidence.content` — the modal used to
     * carry a `description`, which is not a column on the model, so the
     * form opened blank and the save was discarded by the schema's
     * `.strip()`. Only editable for TEXT/LINK; see @/lib/evidence-content.
     */
    content: string | null;
    ownerUserId: string | null;
    /** EP-3 — the controls this evidence currently satisfies. */
    controlLinks: ControlOption[];
    /** EP-3 — persisted classification. */
    category: string | null;
    /**
     * #5018 — what the evidence shows. Optional so a caller that cannot seed it
     * sends nothing (an omitted key leaves the stored description untouched).
     */
    description?: string | null;
    /** B8 follow-up — current folder label (null = unfoldered). */
    folder?: string | null;
    /** Current tags (normalised, lower-cased). */
    tags?: string[];
    /** Retention date (ISO) — edited here now (was inline in the table). */
    retentionUntil?: string | null;
    /** EvidenceType — gates the "Replace file" affordance. */
    type: string;
    /** Linked file record id (present for FILE-type evidence). */
    fileRecordId?: string | null;
}

export interface EditEvidenceModalProps {
    open: boolean;
    setOpen: Dispatch<SetStateAction<boolean>>;
    tenantSlug: string;
    /** Full control list for the tenant — powers the multi-select options. */
    controls: ControlOption[];
    initial: EditEvidenceInitial | null;
    onSaved?: () => void;
    /**
     * Offer "Replace file" (FILE evidence). `replaceEvidenceFile` asserts the
     * custom-role `evidence.upload` grant, which edit access does not imply.
     * Defaults to true.
     */
    canReplaceFile?: boolean;
    /**
     * Let the Controls field change the links. A save that adds or removes a
     * link needs the coarse write tier AND `controls.edit`, a key a custom
     * role on a write-tier base can lack (#4326). Without it the field shows
     * the current links read-only and the save sends no `controlIds`, so the
     * links are left exactly as they are.
     */
    canEditControlLinks: boolean;
    /** Categories the workspace already uses, offered after the standard list (#5018). */
    existingCategories?: ReadonlyArray<string>;
}

function controlLabel(c: ControlOption, tc: (text: string) => string = (text) => text): string {
    return `${c.annexId || c.code || 'Custom'}: ${tc(c.name)}`;
}

export function EditEvidenceModal({
    open,
    setOpen,
    tenantSlug,
    controls,
    initial,
    onSaved,
    canReplaceFile = true,
    canEditControlLinks,
    existingCategories = [],
}: EditEvidenceModalProps) {
    const apiUrl = useTenantApiUrl();
    const t = useTranslations('evidence');
    const tc = useContentText();
    const [title, setTitle] = useState('');
    const [content, setContent] = useState('');
    // Comma-separated in the input; normalised to an array on submit.
    const [tagsInput, setTagsInput] = useState('');
    /** Did the caller seed `initial.tags`? See the reset effect below. */
    const [tagsSeeded, setTagsSeeded] = useState(false);
    // FILE evidence stores its object-storage pathKey in `content`, so the
    // body field is hidden AND withheld from the PUT for that type.
    const contentEditable = isEvidenceContentEditable(initial?.type);
    const [ownerUserId, setOwnerUserId] = useState<string | null>(null);
    // EP-3 — multi-select control links.
    const [selectedControls, setSelectedControls] = useState<
        ComboboxOption<ControlOption>[]
    >([]);
    // EP-3 — editable category.
    const [category, setCategory] = useState('');
    // #5018 — sent only when the caller seeded it, like tags.
    const [description, setDescription] = useState('');
    const [descriptionSeeded, setDescriptionSeeded] = useState(false);
    // B8 follow-up — folder is editable post-create.
    const [folder, setFolder] = useState('');
    // Retention date — moved here from the inline table column. Held as a
    // YMD string; the initial value is remembered so we only hit the
    // retention endpoint when it actually changes.
    const [retentionDate, setRetentionDate] = useState('');
    const [initialRetention, setInitialRetention] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isDirty, setIsDirty] = useState(false);
    // PART 4 — replace-file affordance (FILE-type evidence only).
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [replacing, setReplacing] = useState(false);
    // Set when a file was replaced while the form held other unsaved edits:
    // the modal stays open so those edits are not lost, and says so.
    const [replacedNotice, setReplacedNotice] = useState<'saved' | 'sending' | null>(null);

    const controlOptions = useMemo<ComboboxOption<ControlOption>[]>(
        () =>
            controls.map((c) => ({
                value: c.id,
                label: controlLabel(c, tc),
                meta: c,
            })),
        [controls, tc],
    );
    // The chosen controls as shown: the state keeps the options as seeded,
    // their names follow the reader's language.
    const shownControls = useMemo(
        () => selectedControls.map((o) => (o.meta ? { ...o, label: controlLabel(o.meta, tc) } : o)),
        [selectedControls, tc],
    );

    // Seed from `initial` when the modal opens; reset dirty + error
    // each time so a re-open after cancel reads clean.
    useEffect(() => {
        if (open && initial) {
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setTitle(initial.title);
            setContent(initial.content ?? '');
            setTagsInput((initial.tags ?? []).join(', '));
            // Whether the CALLER told us the current tags at all. `tags` is
            // optional on `EditEvidenceInitial`, so a seed site that omits it
            // type-checks — and this field then renders empty, which is
            // indistinguishable from "this evidence has no tags".
            //
            // The payload reconciles tags to exactly what it sends, so an
            // unseeded modal used to submit `[]` and delete every tag on the
            // row. Tracking seeded-ness lets the submit omit the field
            // entirely when we were never told, which the usecase treats as
            // "leave tags alone" (`if (data.tags !== undefined)`).
            setTagsSeeded(initial.tags !== undefined);
            setOwnerUserId(initial.ownerUserId);
            // Prefer the shared option (stable label) but fall back to a
            // synthesised option so a control missing from the loaded
            // list still renders a chip.
            setSelectedControls(
                (initial.controlLinks ?? []).map((c) => {
                    const found = controlOptions.find((o) => o.value === c.id);
                    return (
                        found ?? { value: c.id, label: controlLabel(c), meta: c }
                    );
                }),
            );
            setCategory(initial.category ?? '');
            setDescription(initial.description ?? '');
            setDescriptionSeeded(initial.description !== undefined);
            setFolder(initial.folder ?? '');
            const ymd = initial.retentionUntil ? initial.retentionUntil.split('T')[0] : '';
            setRetentionDate(ymd);
            setInitialRetention(ymd);
            setSubmitting(false);
            setReplacing(false);
            setReplacedNotice(null);
            setError(null);
            setIsDirty(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, initial]);

    // A link's body is its URL, which the server refuses to clear.
    const isLink = initial?.type === 'LINK';
    const linkNeedsUrl = isLink && !content.trim();
    const canSubmit = title.trim().length > 0 && !linkNeedsUrl && !submitting;

    const submit = async () => {
        if (!initial) return;
        setSubmitting(true);
        setError(null);
        try {
            const res = await fetch(apiUrl(`/evidence/${initial.id}`), {
                // The tenant evidence route exposes PUT (not PATCH) for
                // metadata updates; a PATCH 405'd, surfacing as the
                // generic "Failed to update evidence" on every save.
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title,
                    // Only send the body when this type owns it. For FILE
                    // evidence `content` is the storage pathKey — sending
                    // the (hidden, empty) field would detach the file.
                    ...(contentEditable ? { content: content || null } : {}),
                    // Reconciled server-side to exactly this set; the
                    // repository normalises (trim + lower-case). Sent ONLY
                    // when the caller seeded the current tags — omitting the
                    // key leaves them untouched, whereas sending `[]` from a
                    // modal that was never told the current set deletes them.
                    ...(tagsSeeded
                        ? {
                              tags: tagsInput
                                  .split(',')
                                  .map((t) => t.trim())
                                  .filter(Boolean),
                          }
                        : {}),
                    ownerUserId: ownerUserId || null,
                    // EP-3 — reconcile the whole link set. Never send the
                    // legacy singular `controlId`. Sent ONLY when the field is
                    // editable: an omitted key leaves the links untouched,
                    // where any set sent is the set the record ends up with.
                    ...(canEditControlLinks
                        ? { controlIds: selectedControls.map((o) => o.value) }
                        : {}),
                    category: category.trim() || null,
                    // #5018 — sent only when seeded: an omitted key leaves the
                    // stored description alone, where a blank one clears it.
                    ...(descriptionSeeded ? { description: description.trim() || null } : {}),
                    // B8 follow-up — empty string clears the folder
                    // (the usecase null-coerces); a non-empty value
                    // sets it. `undefined` would skip the update.
                    folder: folder.trim() || null,
                }),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                setError(apiErrorMessage(err, t('edit.updateFailed')));
                return;
            }
            // Retention moved into this modal — persist via the dedicated
            // retention endpoint, but only when the date actually changed.
            if (retentionDate !== initialRetention) {
                const rr = await fetch(apiUrl(`/evidence/${initial.id}/retention`), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        retentionUntil: retentionDate
                            ? new Date(retentionDate).toISOString()
                            : null,
                        retentionPolicy: retentionDate ? 'FIXED_DATE' : 'NONE',
                    }),
                });
                if (!rr.ok) {
                    // PARTIAL SAVE. The PUT above already committed every
                    // other field, so this is not "the save failed" — it is
                    // "the save half-succeeded", and the user has to be told
                    // which half.
                    //
                    // `apiErrorMessage(body, fallback)` returns the SERVER's
                    // message whenever there is one and only falls back
                    // otherwise, so passing the honest string as the fallback
                    // meant it was displaced by e.g. "Evidence not found" on
                    // every real failure — which reads as nothing having been
                    // saved. Lead with what happened, append the server's
                    // detail after it.
                    const err = await rr.json().catch(() => ({}));
                    const detail = apiErrorMessage(err, '');
                    setError(
                        detail
                            ? `${t('edit.retentionFailed')}: ${detail}`
                            : t('edit.retentionFailed'),
                    );
                    // The details ARE persisted, so the list behind the modal
                    // is now stale. Refresh it: leaving it unrefreshed is what
                    // makes a partial save look like a total failure even when
                    // the message says otherwise.
                    onSaved?.();
                    // Deliberately NOT clearing isDirty and NOT closing — the
                    // retention change genuinely is unsaved, so the
                    // unsaved-changes guard should still fire and the user
                    // keeps the modal to retry. Re-submitting re-sends the
                    // metadata PUT, which is idempotent.
                    return;
                }
            }
            setIsDirty(false);
            setOpen(false);
            onSaved?.();
        } catch {
            // A thrown fetch (offline, blocked) used to escape `try/finally`
            // as an unhandled rejection: no message, and the form unchanged.
            setError(t('edit.updateFailed'));
        } finally {
            setSubmitting(false);
        }
    };

    // PART 4 — replace the backing file of a FILE-type evidence record.
    const handleReplaceFile = async (file: File) => {
        if (!initial) return;
        setReplacing(true);
        setError(null);
        try {
            if (goesInPieces(file)) {
                await sendInPieces(apiUrl('/uploads'), file, { purpose: 'EVIDENCE_REPLACEMENT', targetId: initial.id });
                setReplacedNotice(isDirty ? 'sending' : null);
                if (!isDirty) setOpen(false);
                return;
            }
            const formData = new FormData();
            formData.append('file', file);
            const res = await fetch(apiUrl(`/evidence/${initial.id}/replace`), {
                method: 'POST',
                body: formData,
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                setError(apiErrorMessage(err, t('edit.replaceFailed')));
                return;
            }
            onSaved?.();
            // The replacement is saved on its own; the rest of the form is
            // not. Closing here (the raw setter, past the unsaved-changes
            // guard) dropped every other edit without asking, so with edits
            // pending the modal stays open for them to be saved.
            if (isDirty) setReplacedNotice('saved');
            else setOpen(false);
        } catch (err) {
            // A refusal carries the server's sentence; a lost line, none.
            setError(extractMutationError(err, t('edit.replaceFailed')));
        } finally {
            setReplacing(false);
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    };

    const busy = submitting || replacing;

    // Unsaved-changes guard, as the task and audit forms ask it (#4966). It
    // used to be `window.confirm`, the browser's dialog, whose buttons are in
    // the browser's language. <ConfirmDialog> is async, so the close request
    // is PARKED in `pendingClose` until the user answers.
    const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
    const pendingClose = useRef<SetStateAction<boolean> | null>(null);
    const guardedSetOpen = useCallback<Dispatch<SetStateAction<boolean>>>(
        (next) => {
            const wantClose =
                typeof next === 'function' ? !next(true) : next === false;
            if (wantClose) {
                if (busy) return;
                if (isDirty) {
                    pendingClose.current = next;
                    setConfirmDiscardOpen(true);
                    return;
                }
            }
            setOpen(next);
        },
        [busy, isDirty, setOpen],
    );
    const close = () => guardedSetOpen(false);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        void submit();
    };

    const markDirty = () => setIsDirty(true);

    return (
        <Modal
            showModal={open}
            setShowModal={guardedSetOpen}
            size="lg"
            title={t('edit.title')}
            description={t('edit.description')}
            preventDefaultClose={busy}
        >
            <Modal.Header
                title={t('edit.title')}
                description={t('edit.description')}
            />
            <Modal.Form id="edit-evidence-form" onSubmit={handleSubmit}>
                <Modal.Body>
                    {error && (
                        <div
                            className="mb-4 rounded-lg border border-border-error bg-bg-error px-3 py-2 text-sm text-content-error"
                            id="edit-evidence-error"
                            role="alert"
                        >
                            {error}
                        </div>
                    )}
                    {replacedNotice && !error && (
                        <InlineNotice
                            variant="success"
                            id="edit-evidence-replaced"
                            className="mb-4"
                        >
                            {t(replacedNotice === 'sending' ? 'edit.replaceSending' : 'edit.replacedKeepEditing')}
                        </InlineNotice>
                    )}
                    <fieldset
                        disabled={submitting}
                        className="m-0 p-0 border-0 space-y-default"
                    >
                        <FormField label={t('edit.titleLabel')} required>
                            <Input
                                id="edit-evidence-title-input"
                                value={title}
                                onChange={(e) => {
                                    setTitle(e.target.value);
                                    markDirty();
                                }}
                                required
                            />
                        </FormField>
                        {/* Body. Hidden for FILE evidence, whose `content`
                            is the internal storage pathKey rather than
                            anything a user wrote. A note's body is labelled
                            as the create form labels it ("Content"), so it is
                            never a second "Description" beside the
                            Description field below (#5764). */}
                        {contentEditable && (
                        <FormField
                            label={isLink ? t('edit.addressLabel') : t('text.contentLabel')}
                            error={linkNeedsUrl ? t('edit.linkNeedsUrl') : undefined}
                        >
                            <Textarea
                                id="edit-evidence-description"
                                className="h-24"
                                value={content}
                                onChange={(e) => {
                                    setContent(e.target.value);
                                    markDirty();
                                }}
                            />
                        </FormField>
                        )}
                        <FormField
                            label={t('edit.tagsLabel')}
                            description={t('edit.tagsDesc')}
                        >
                            <Input
                                id="edit-evidence-tags"
                                type="text"
                                value={tagsInput}
                                placeholder={t('edit.tagsPlaceholder')}
                                onChange={(e) => {
                                    setTagsInput(e.target.value);
                                    markDirty();
                                }}
                                autoComplete="off"
                            />
                        </FormField>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-default">
                            <FormField label={t('edit.ownerLabel')}>
                                <UserCombobox
                                    id="edit-evidence-owner-input"
                                    name="ownerUserId"
                                    tenantSlug={tenantSlug}
                                    selectedId={ownerUserId}
                                    onChange={(userId) => {
                                        setOwnerUserId(userId ?? null);
                                        markDirty();
                                    }}
                                    placeholder={t('edit.unassigned')}
                                />
                            </FormField>
                            {/* EP-3 — editable category. */}
                            <EvidenceCategoryField
                                id="edit-evidence-category-input"
                                value={category}
                                onChange={(v) => {
                                    setCategory(v);
                                    markDirty();
                                }}
                                existingCategories={existingCategories}
                            />
                        </div>
                        {descriptionSeeded && (
                            <EvidenceDescriptionField
                                id="edit-evidence-description-input"
                                value={description}
                                onChange={(v) => {
                                    setDescription(v);
                                    markDirty();
                                }}
                            />
                        )}
                        {/* EP-3 — multi-select control links. Sends
                            `controlIds` on save; the usecase reconciles
                            the add/remove diff. Read-only for a role that
                            may not change links (see `canEditControlLinks`). */}
                        {canEditControlLinks ? (
                        <FormField
                            label={t('edit.controlsLabel')}
                            description={t('edit.controlsDesc')}
                        >
                            <Combobox<true, ControlOption>
                                multiple
                                id="edit-evidence-control-input"
                                name="controlIds"
                                options={controlOptions}
                                selected={shownControls}
                                setSelected={(opts) => {
                                    setSelectedControls(opts);
                                    markDirty();
                                }}
                                placeholder={t('edit.controlsPlaceholder')}
                                searchPlaceholder={t('edit.controlsSearchPlaceholder')}
                                emptyState={t('edit.controlsEmpty')}
                                matchTriggerWidth
                                forceDropdown
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                        ) : (
                        <FormField
                            label={t('edit.controlsLabel')}
                            description={t('edit.controlsReadOnlyDesc')}
                        >
                            <div id="edit-evidence-controls-readonly" className="text-sm text-content-default">
                                {shownControls.length > 0 ? (
                                    <ul className="space-y-tight">
                                        {shownControls.map((o) => (
                                            <li key={o.value}>{o.label}</li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="text-content-muted">{t('detail.noControlsLinked')}</p>
                                )}
                            </div>
                        </FormField>
                        )}
                        {/* B8 follow-up — folder is editable post-
                            create. Clearing the field re-files the
                            evidence as unfoldered. */}
                        <FormField label={t('edit.folderLabel')}>
                            <Input
                                id="edit-evidence-folder-input"
                                data-testid="edit-evidence-folder-input"
                                value={folder}
                                onChange={(e) => {
                                    setFolder(e.target.value);
                                    markDirty();
                                }}
                                placeholder={t('edit.folderPlaceholder')}
                            />
                        </FormField>
                        {/* Retention date — moved here from the inline
                            table column. Clearing it sets the policy back
                            to NONE. */}
                        <FormField
                            label={t('edit.retentionLabel')}
                            description={t('edit.retentionDesc')}
                        >
                            <DatePicker
                                id="edit-evidence-retention-input"
                                className="w-full"
                                placeholder={t('edit.retentionPlaceholder')}
                                clearable
                                align="start"
                                value={parseYMD(retentionDate)}
                                onChange={(next) => {
                                    setRetentionDate(toYMD(next) ?? '');
                                    markDirty();
                                }}
                                disabledDays={{ before: startOfUtcDay(new Date()) }}
                                aria-label={t('edit.retentionAria')}
                            />
                        </FormField>
                    </fieldset>
                    {/* PART 4 — replace the backing file. FILE-type
                        evidence only. Sits outside the main fieldset so
                        it stays actionable even while a metadata save is
                        in flight would be wrong — it shares the busy
                        gate below instead. */}
                    {initial?.type === 'FILE' && canReplaceFile && (
                        <div className="mt-default border-t border-border-subtle pt-default">
                            <FormField
                                label={t('edit.replaceFileLabel')}
                                description={t('edit.replaceFileDesc')}
                            >
                                <div className="flex items-center gap-default">
                                    <input
                                        ref={fileInputRef}
                                        id="edit-evidence-replace-input"
                                        type="file"
                                        className="input w-full"
                                        disabled={busy}
                                        onChange={(e) => {
                                            const f = e.target.files?.[0];
                                            if (f) void handleReplaceFile(f);
                                        }}
                                    />
                                    {replacing && (
                                        <span className="shrink-0 text-xs text-content-muted">
                                            {t('edit.replacing')}
                                        </span>
                                    )}
                                </div>
                            </FormField>
                        </div>
                    )}
                </Modal.Body>
                <Modal.Actions>
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={close}
                        disabled={busy}
                        id="edit-evidence-cancel-btn"
                    >
                        {t('edit.cancel')}
                    </Button>
                    <Button
                        type="submit"
                        variant="primary"
                        size="sm"
                        disabled={!canSubmit || replacing}
                        id="edit-evidence-submit-btn"
                    >
                        {submitting ? t('edit.saving') : t('edit.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Form>
            {/* `warning`, not `danger`: unsaved edits are recoverable by
                retyping, and "Discard" is the verb for unsaved state. */}
            <ConfirmDialog
                showModal={confirmDiscardOpen}
                setShowModal={setConfirmDiscardOpen}
                tone="warning"
                title={t('edit.discardTitle')}
                description={t('edit.discardConfirm')}
                confirmLabel={t('edit.discardConfirmLabel')}
                cancelLabel={t('edit.discardCancelLabel')}
                onConfirm={() => {
                    const next = pendingClose.current ?? false;
                    pendingClose.current = null;
                    setOpen(next);
                }}
                onCancel={() => {
                    // Keep the form open with the edits intact.
                    pendingClose.current = null;
                }}
            />
        </Modal>
    );
}
