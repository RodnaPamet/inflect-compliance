'use client';

/**
 * Client-side controls (#6017, ISA 402).
 *
 * The controls a vendor's SOC 1 or SOC 2 report says the CLIENT must operate
 * for the vendor's own controls to work (complementary user entity controls),
 * each linked to the workspace's own control that meets it.
 *
 * Numbers and paraphrase only: a row holds the report's own number and a
 * short paraphrase, and the form says so. The summary reports how many are
 * linked out of how many are recorded; with none recorded it shows the empty
 * state, never "all covered". A linked control that was deleted reads as
 * "Control deleted", which the server counts as not linked.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { DataTable, createColumns } from '@/components/ui/table';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { EntityPicker } from '@/components/ui/entity-picker';
import { Modal } from '@/components/ui/modal';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToastWithUndo, useToast } from '@/components/ui/hooks';
import { useWithoutHeld } from '@/lib/hooks/pending-removals';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { apiErrorMessage } from '@/lib/api-error';
import { isClientControlSourceDocumentType } from '@/lib/vendor-document-types';

/** Mirrors `VendorClientControlView` in `usecases/vendor-client-controls.ts`. */
export interface ClientControlRow {
    id: string;
    reference: string | null;
    description: string;
    createdAt: string;
    document: { id: string; title: string | null; type: string } | null;
    control: { id: string; code: string | null; name: string; status: string } | null;
    controlDeleted: boolean;
}

interface ClientControlList {
    rows: ClientControlRow[];
    summary: { total: number; linked: number; truncated: boolean };
}

interface SourceDoc {
    id: string;
    type: string;
    title?: string | null;
}

interface EditorState {
    id: string | null;
    reference: string;
    description: string;
    documentId: string;
    controlId: string;
}

const REFERENCE_MAX = 40;
const DESCRIPTION_MAX = 1000;

export function VendorClientControlsPanel({
    tenantSlug,
    vendorId,
    canWrite,
    onChange,
}: {
    tenantSlug: string;
    vendorId: string;
    canWrite: boolean;
    /** Called after a write, so the page can refresh the tab count. */
    onChange?: () => void;
}) {
    const tx = useTranslations('vendors');
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const triggerUndoToast = useToastWithUndo();
    const toast = useToast();

    const listUrl = apiUrl(`/vendors/${vendorId}/client-controls`);
    const [read, setRead] = useState<ClientControlList | null>(null);
    const list = useWithoutHeld(listUrl, read);
    const [loadFailed, setLoadFailed] = useState(false);
    const [sourceDocs, setSourceDocs] = useState<SourceDoc[]>([]);
    const [editor, setEditor] = useState<EditorState | null>(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);

    const load = useCallback(async () => {
        try {
            const res = await fetch(apiUrl(`/vendors/${vendorId}/client-controls`));
            if (!res.ok) {
                setLoadFailed(true);
                return;
            }
            setRead((await res.json()) as ClientControlList);
            setLoadFailed(false);
        } catch {
            setLoadFailed(true);
        }
    }, [apiUrl, vendorId]);

    const loadSourceDocs = useCallback(async () => {
        try {
            const res = await fetch(apiUrl(`/vendors/${vendorId}/documents`));
            if (!res.ok) return;
            const docs = (await res.json()) as SourceDoc[];
            setSourceDocs(docs.filter((d) => isClientControlSourceDocumentType(d.type)));
        } catch {
            // The source is optional; a failed read leaves the choice empty.
        }
    }, [apiUrl, vendorId]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void load();
    }, [load]);

    const docLabel = useCallback(
        (doc: { title?: string | null; type: string }) => {
            const typeLabel = tx(`docTypeLabels.${doc.type}`);
            return doc.title ? `${doc.title} (${typeLabel})` : typeLabel;
        },
        [tx],
    );

    const sourceOptions: ComboboxOption[] = useMemo(
        () => [
            { value: '', label: tx('detail.clientControls.noSource') },
            ...sourceDocs.map((d) => ({ value: d.id, label: docLabel(d) })),
        ],
        [sourceDocs, docLabel, tx],
    );

    const openAdd = () => {
        setSaveError(null);
        setEditor({ id: null, reference: '', description: '', documentId: '', controlId: '' });
        void loadSourceDocs();
    };

    const openEdit = useCallback(
        (row: ClientControlRow) => {
            setSaveError(null);
            setEditor({
                id: row.id,
                reference: row.reference ?? '',
                description: row.description,
                documentId: row.document?.id ?? '',
                controlId: row.control?.id ?? '',
            });
            void loadSourceDocs();
        },
        [loadSourceDocs],
    );

    const save = async () => {
        if (!editor) return;
        setSaving(true);
        setSaveError(null);
        const body = {
            reference: editor.reference.trim() || null,
            description: editor.description,
            documentId: editor.documentId || null,
            controlId: editor.controlId || null,
        };
        try {
            const res = await fetch(
                apiUrl(
                    editor.id
                        ? `/vendors/${vendorId}/client-controls/${editor.id}`
                        : `/vendors/${vendorId}/client-controls`,
                ),
                {
                    method: editor.id ? 'PATCH' : 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                },
            );
            if (!res.ok) {
                // A refused save keeps the form and what was typed into it.
                const payload = await res.json().catch(() => null);
                setSaveError(apiErrorMessage(payload, tx('detail.clientControls.saveFailed')));
                return;
            }
            setEditor(null);
            await load();
            onChange?.();
        } catch {
            setSaveError(tx('detail.clientControls.saveFailed'));
        } finally {
            setSaving(false);
        }
    };

    const removeClientControl = (id: string) => {
        const without = (l: ClientControlList | null) => {
            const gone = l?.rows.find((r) => r.id === id);
            if (!l || !gone) return l;
            const { total, linked } = l.summary;
            return {
                rows: l.rows.filter((r) => r !== gone),
                summary: { ...l.summary, total: total - 1, linked: gone.control ? linked - 1 : linked },
            };
        };
        triggerUndoToast({
            removedFrom: [{ key: listUrl, without }],
            message: tx('detail.clientControls.removed'),
            undoMessage: tx('detail.undo'),
            action: async () => {
                const res = await fetch(apiUrl(`/vendors/${vendorId}/client-controls/${id}`), {
                    method: 'DELETE',
                });
                if (!res.ok) throw new Error(tx('detail.clientControls.removeFailed'));
                setRead(without);
                onChange?.();
            },
            onError: () => toast.error(tx('detail.clientControls.removeFailed')),
        });
    };

    // Rebuilt each render: the remove handler reads the current list.
    const columns = createColumns<ClientControlRow>([
        {
            id: 'reference',
            header: tx('detail.clientControls.colReference'),
            cell: ({ row }) => (
                <span className="whitespace-nowrap">{row.original.reference || '—'}</span>
            ),
        },
        {
            id: 'description',
            header: tx('detail.clientControls.colDescription'),
            cell: ({ row }) => <span className="whitespace-pre-wrap">{row.original.description}</span>,
        },
        {
            id: 'source',
            header: tx('detail.clientControls.colSource'),
            cell: ({ row }) =>
                row.original.document ? (
                    <span className="text-content-muted">{docLabel(row.original.document)}</span>
                ) : (
                    <span className="text-content-subtle">{tx('detail.clientControls.noSource')}</span>
                ),
        },
        {
            id: 'control',
            header: tx('detail.clientControls.colControl'),
            cell: ({ row }) => {
                const c = row.original.control;
                if (c) {
                    return (
                        <Link
                            href={tenantHref(`/controls/${c.id}`)}
                            className="text-content-info hover:underline"
                        >
                            {c.code ? `${c.code} — ${c.name}` : c.name}
                        </Link>
                    );
                }
                return row.original.controlDeleted ? (
                    <StatusBadge variant="error">{tx('detail.clientControls.controlDeleted')}</StatusBadge>
                ) : (
                    <StatusBadge variant="warning">{tx('detail.clientControls.notLinked')}</StatusBadge>
                );
            },
        },
        ...(canWrite
            ? [
                  {
                      id: 'actions',
                      header: '',
                      cell: ({ row }) => {
                          const ref = row.original.reference || row.original.description.slice(0, 40);
                          return (
                              <div className="flex flex-wrap gap-compact">
                                  <button
                                      type="button"
                                      className="text-content-info text-xs hover:underline"
                                      aria-label={tx('detail.clientControls.editAria', { ref })}
                                      onClick={() => openEdit(row.original)}
                                  >
                                      {tx('detail.clientControls.edit')}
                                  </button>
                                  <button
                                      type="button"
                                      className="text-content-error text-xs hover:underline"
                                      aria-label={tx('detail.clientControls.removeAria', { ref })}
                                      onClick={() => removeClientControl(row.original.id)}
                                  >
                                      {tx('detail.clientControls.remove')}
                                  </button>
                              </div>
                          );
                      },
                  } as Parameters<typeof createColumns<ClientControlRow>>[0][number],
              ]
            : []),
    ]);

    const total = list?.summary.total ?? 0;

    return (
        <div className="space-y-default" id="vendor-client-controls-panel">
            <p className="text-sm text-content-muted">{tx('detail.clientControls.intro')}</p>
            <div className="flex flex-wrap items-center justify-between gap-compact">
                {list && total > 0 ? (
                    <p className="text-sm text-content-default" id="vendor-client-controls-summary">
                        {tx('detail.clientControls.summary', { linked: list.summary.linked, total })}
                    </p>
                ) : (
                    <span />
                )}
                {canWrite && (
                    <Button
                        variant="secondary"
                        icon={<Plus />}
                        onClick={openAdd}
                        id="add-client-control-btn"
                    >
                        {tx('detail.clientControls.add')}
                    </Button>
                )}
            </div>
            {list?.summary.truncated && (
                <p className="text-xs text-content-muted" id="vendor-client-controls-truncated">
                    {tx('detail.clientControls.truncated', { count: total })}
                </p>
            )}
            {loadFailed ? (
                <p className="text-sm text-content-error" role="alert" id="vendor-client-controls-load-failed">
                    {tx('detail.clientControls.loadFailed')}
                </p>
            ) : list && total === 0 ? (
                <InlineEmptyState
                    title={tx('detail.clientControls.emptyTitle')}
                    description={tx('detail.clientControls.emptyDescription')}
                />
            ) : (
                <DataTable
                    data={list?.rows ?? []}
                    columns={columns}
                    getRowId={(r) => r.id}
                    loading={!list}
                    emptyState={tx('detail.clientControls.emptyTitle')}
                    data-testid="vendor-client-controls-table"
                />
            )}

            <Modal
                showModal={editor !== null}
                setShowModal={(open) => {
                    if (!open) setEditor(null);
                }}
                title={editor?.id ? tx('detail.clientControls.editTitle') : tx('detail.clientControls.addTitle')}
            >
                <Modal.Header
                    title={editor?.id ? tx('detail.clientControls.editTitle') : tx('detail.clientControls.addTitle')}
                />
                <Modal.Body>
                    {editor && (
                        <div className="space-y-default">
                            <FormField label={tx('detail.clientControls.reference')}>
                                <Input
                                    id="client-control-reference"
                                    value={editor.reference}
                                    maxLength={REFERENCE_MAX}
                                    placeholder={tx('detail.clientControls.referencePlaceholder')}
                                    onChange={(e) => setEditor((p) => (p ? { ...p, reference: e.target.value } : p))}
                                />
                            </FormField>
                            <FormField
                                label={tx('detail.clientControls.description')}
                                description={tx('detail.clientControls.descriptionHint')}
                                required
                            >
                                <Textarea
                                    id="client-control-description"
                                    className="w-full h-24"
                                    value={editor.description}
                                    maxLength={DESCRIPTION_MAX}
                                    onChange={(e) =>
                                        setEditor((p) => (p ? { ...p, description: e.target.value } : p))
                                    }
                                />
                            </FormField>
                            <FormField label={tx('detail.clientControls.source')}>
                                <Combobox
                                    id="client-control-source"
                                    hideSearch
                                    selected={sourceOptions.find((o) => o.value === editor.documentId) ?? null}
                                    setSelected={(opt) =>
                                        setEditor((p) => (p ? { ...p, documentId: opt?.value ?? '' } : p))
                                    }
                                    options={sourceOptions}
                                    placeholder={tx('detail.clientControls.sourcePlaceholder')}
                                    matchTriggerWidth
                                />
                            </FormField>
                            {sourceDocs.length === 0 && (
                                <p className="text-xs text-content-muted -mt-1">
                                    {tx('detail.clientControls.sourceNone')}
                                </p>
                            )}
                            <FormField label={tx('detail.clientControls.control')}>
                                <div className="flex flex-wrap items-center gap-compact">
                                    <EntityPicker
                                        tenantSlug={tenantSlug}
                                        entityType="CONTROL"
                                        value={editor.controlId}
                                        onChange={(id) => setEditor((p) => (p ? { ...p, controlId: id } : p))}
                                        id="client-control-control"
                                        testId="client-control-control-picker"
                                        placeholder={tx('detail.clientControls.controlPlaceholder')}
                                    />
                                    {editor.controlId && (
                                        <button
                                            type="button"
                                            className="text-content-muted text-xs hover:underline"
                                            id="client-control-clear-control"
                                            onClick={() => setEditor((p) => (p ? { ...p, controlId: '' } : p))}
                                        >
                                            {tx('detail.clientControls.clearControl')}
                                        </button>
                                    )}
                                </div>
                            </FormField>
                            {saveError && (
                                <p className="text-sm text-content-error" role="alert" id="client-control-save-error">
                                    {saveError}
                                </p>
                            )}
                        </div>
                    )}
                </Modal.Body>
                <Modal.Footer>
                    <Modal.Actions>
                        <Button variant="secondary" onClick={() => setEditor(null)}>
                            {tx('detail.clientControls.cancel')}
                        </Button>
                        <Button
                            variant="primary"
                            onClick={save}
                            disabled={saving || !editor || !editor.description.trim()}
                            id="client-control-save"
                        >
                            {tx('detail.clientControls.save')}
                        </Button>
                    </Modal.Actions>
                </Modal.Footer>
            </Modal>
        </div>
    );
}
