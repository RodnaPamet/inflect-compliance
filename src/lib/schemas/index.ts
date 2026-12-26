/**
 * Zod schemas for all API request bodies.
 * All schemas use .strip() to remove unknown fields.
 *
 * Naming convention:
 *   Create<Entity>Schema — for POST (required fields)
 *   Update<Entity>Schema — for PUT (partial or full updates)
 *
 * GAP-10 — these schemas are also the single source of truth for the
 * generated OpenAPI spec. The `.openapi('Name', { description })` calls
 * below register each schema as a named component. Component naming
 * convention is documented in `src/lib/openapi/registry.ts`. Add
 * `.openapi(...)` to every NEW request schema when you add it.
 */
import { EVIDENCE_DESCRIPTION_MAX } from '@/lib/evidence-description';
import { RECORDABLE_CHECKLIST_RESULTS } from '@/lib/audit-checklist-results';
import { RISK_IMPORT_MAX_ROWS } from '@/lib/risk-import-limits';
import { z } from '@/lib/openapi/zod';
import { httpUrl } from '@/lib/schemas/http-url';
import { RECORDABLE_VENDOR_DOCUMENT_TYPES } from '@/lib/vendor-document-types';
// `AssetType` is a Prisma enum on a NOT NULL column. Declaring it as
// `z.string()` let any value through Zod and fail at the driver, which
// `withApiErrorHandling` could only render as a 500 — a validation error
// reported as a server fault. `z.nativeEnum` moves the rejection back to
// the boundary where it belongs. Safe to import here: this module is
// server-only (no 'use client' file imports it).
import { AssetType, FindingSeverity, FindingType } from '@prisma/client';

export const EmptyBodySchema = z.object({}).strip().openapi('EmptyBody', {
    description: 'Empty request body. Used by mutation endpoints whose semantics live entirely in the URL (e.g. POST /restore on a soft-deleted resource).',
});

// ─── Assets ───

export const CreateAssetSchema = z.object({
    name: z.string().min(1, 'Name is required'),
    type: z.nativeEnum(AssetType),
    status: z.enum(['ACTIVE', 'RETIRED']).optional(),
    classification: z.string().optional(),
    owner: z.string().optional(),
    ownerUserId: z.string().optional().nullable(),    // Real user reference — the asset owner (people picker)
    location: z.string().optional(),
    confidentiality: z.coerce.number().int().min(1).max(5).optional().default(3),
    integrity: z.coerce.number().int().min(1).max(5).optional().default(3),
    availability: z.coerce.number().int().min(1).max(5).optional().default(3),
    dependencies: z.string().optional().nullable(),
    businessProcesses: z.string().optional().nullable(),
    dataResidency: z.string().optional().nullable(),
    retention: z.string().optional().nullable(),
    // Structured retention-expiry date (YYYY-MM-DD or ISO) — the machine date
    // the data-lifecycle sweep acts on, distinct from the free-text `retention`
    // policy note above. Coerced to a Date in the usecase.
    retentionUntil: z.string().optional().nullable(),
    // Product-identity fields — power CVE→asset matching (Asset.cpe/vendor/product/version).
    cpe: z.string().optional().nullable(),
    vendor: z.string().optional().nullable(),
    product: z.string().optional().nullable(),
    version: z.string().optional().nullable(),
    // External-system reference (CMDB id, ticket key, …). Displayed on the
    // detail page and editable in the create/edit forms — previously the
    // column existed and rendered but no schema accepted it, so it could
    // never be written via the API.
    externalRef: z.string().optional().nullable(),
}).strip().openapi('AssetCreateRequest', {
    description: 'Payload for creating a tenant asset. CIA scores default to 3 when omitted; classification + owner + location are free-text.',
});

export const UpdateAssetSchema = z.object({
    name: z.string().min(1).optional(),
    type: z.nativeEnum(AssetType).optional(),
    classification: z.string().optional(),
    owner: z.string().optional(),
    ownerUserId: z.string().optional().nullable(),    // Real user reference — "Assigned to"
    location: z.string().optional(),
    confidentiality: z.coerce.number().int().min(1).max(5).optional(),
    integrity: z.coerce.number().int().min(1).max(5).optional(),
    availability: z.coerce.number().int().min(1).max(5).optional(),
    dependencies: z.string().optional().nullable(),
    businessProcesses: z.string().optional().nullable(),
    dataResidency: z.string().optional().nullable(),
    retention: z.string().optional().nullable(),
    // Structured retention-expiry date (see CreateAssetSchema).
    retentionUntil: z.string().optional().nullable(),
    // Product-identity fields — power CVE→asset matching (Asset.cpe/vendor/product/version).
    cpe: z.string().optional().nullable(),
    vendor: z.string().optional().nullable(),
    product: z.string().optional().nullable(),
    version: z.string().optional().nullable(),
    // External-system reference (CMDB id, ticket key, …) — now editable.
    externalRef: z.string().optional().nullable(),
    // Item 29 — asset lifecycle status. Previously absent here, so the
    // schema's `.strip()` silently dropped any `status` in the body (the
    // edit modal's status field never persisted, and there was no
    // standalone status action). Now accepted so the detail-page status
    // control + the modal both take effect.
    status: z.enum(['ACTIVE', 'RETIRED']).optional(),
}).strip().openapi('AssetUpdateRequest', {
    description: 'Partial update for an asset. Every field is optional; only provided fields are persisted.',
});

/**
 * Bulk asset import — one request instead of N sequential client POSTs.
 * Each row mirrors CreateAssetSchema minus the derived `criticality`
 * (the server always derives it from the CIA triad — the CSV never had a
 * real criticality override, so the column was dead). The import usecase
 * dedupes by name (in-batch + against existing tenant assets) and resolves
 * a free-text `owner` to `ownerUserId` against the tenant roster. Capped at
 * 500 rows per request.
 */
export const BulkImportAssetsSchema = z.object({
    assets: z.array(z.object({
        name: z.string().min(1),
        type: z.nativeEnum(AssetType),
        status: z.enum(['ACTIVE', 'RETIRED']).optional(),
        classification: z.string().optional().nullable(),
        owner: z.string().optional().nullable(),
        ownerUserId: z.string().optional().nullable(),
        location: z.string().optional().nullable(),
        confidentiality: z.coerce.number().int().min(1).max(5).optional(),
        integrity: z.coerce.number().int().min(1).max(5).optional(),
        availability: z.coerce.number().int().min(1).max(5).optional(),
        externalRef: z.string().optional().nullable(),
        dependencies: z.string().optional().nullable(),
        businessProcesses: z.string().optional().nullable(),
        dataResidency: z.string().optional().nullable(),
        retention: z.string().optional().nullable(),
        // Structured retention-expiry date (YYYY-MM-DD or ISO) — matches the
        // per-asset create/update schemas so the CSV importer can bulk-set it.
        retentionUntil: z.string().optional().nullable(),
        cpe: z.string().optional().nullable(),
        vendor: z.string().optional().nullable(),
        product: z.string().optional().nullable(),
        version: z.string().optional().nullable(),
    }).strip()).min(1).max(500),
}).strip().openapi('AssetBulkImportRequest', {
    description: 'Bulk-create assets from a parsed CSV in a single request. Server derives criticality from CIA, dedupes by name, and resolves owner names to members.',
});

// ─── Risks ───

export const CreateRiskSchema = z.object({
    title: z.string().min(1, 'Title is required'),
    description: z.string().optional().nullable(),
    category: z.string().optional().nullable(),
    threat: z.string().optional(),
    vulnerability: z.string().optional(),
    impact: z.coerce.number().int().min(1).max(10).optional().default(3),
    likelihood: z.coerce.number().int().min(1).max(10).optional().default(3),
    treatment: z.string().optional().nullable(),
    treatmentOwner: z.string().optional().nullable(),
    treatmentNotes: z.string().optional().nullable(),
    ownerUserId: z.string().optional().nullable(),    // Real user reference — the risk owner (people picker)
    targetDate: z.string().optional().nullable(),
    nextReviewAt: z.string().optional().nullable(),
    // The template the form started from (#5313 item 48). Provenance only:
    // validated against the template library and recorded in the creation
    // audit row's detailsJson. It was stripped here while the form sent it.
    templateId: z.string().min(1).optional().nullable(),
}).strip().openapi('RiskCreateRequest', {
    description: 'Payload for creating a risk. Inherent score = impact × likelihood; the server computes residualScore separately when treatment data lands. treatmentNotes is encrypted at rest (Epic B field-encryption manifest).',
});

export const UpdateRiskSchema = z.object({
    title: z.string().min(1).optional(),
    // description / category were MISSING here until 2026-08-05 while the
    // usecase wrote them (updateRisk) and the edit modal sent them — and
    // this schema ends in `.strip()`, so the values were silently dropped:
    // PUT returned 200, the modal closed, the edit was gone. That made
    // Risk.description and Risk.category effectively write-once-at-create
    // for the whole product. Shapes mirror CreateRiskSchema exactly so the
    // two paths cannot disagree about nullability.
    description: z.string().optional().nullable(),
    category: z.string().optional().nullable(),
    // `.nullable()` matters here, not just cosmetically: both columns are
    // `String?`, and the usecase honours an explicit null as "clear this".
    // Without it the schema rejected null with a 400, so the clear could
    // never reach the usecase — a second layer of the same unclearable-field
    // defect, found by the round-trip test rather than by reading the code.
    threat: z.string().optional().nullable(),
    vulnerability: z.string().optional().nullable(),
    impact: z.coerce.number().int().min(1).max(10).optional(),
    likelihood: z.coerce.number().int().min(1).max(10).optional(),
    // RQ2-1 — direct residual assessment (both-or-neither; the
    // usecase derives residualScore and rejects an incomplete pair).
    residualLikelihood: z.coerce.number().int().min(1).max(10).optional(),
    residualImpact: z.coerce.number().int().min(1).max(10).optional(),
    // RQ2-1 — optional rationale recorded on the score-provenance
    // ledger event when a score dimension changes.
    scoreJustification: z.string().max(2000).optional().nullable(),
    treatment: z.string().optional().nullable(),
    treatmentOwner: z.string().optional().nullable(),
    treatmentNotes: z.string().optional().nullable(),
    ownerUserId: z.string().optional().nullable(),    // Real user reference — "Assigned to"
    targetDate: z.string().optional().nullable(),
    // Same 2026-08-05 omission as description/category above: written by
    // updateRisk, sent by the detail page's Next-Review DatePicker, and
    // stripped in between.
    nextReviewAt: z.string().optional().nullable(),
}).strip().refine(
    (d) => (d.residualLikelihood === undefined) === (d.residualImpact === undefined),
    { message: 'residualLikelihood and residualImpact must be supplied together' },
).openapi('RiskUpdateRequest', {
    description: 'Partial update for a risk. All fields optional. residualLikelihood/residualImpact must be supplied together; residualScore is derived server-side and every score change lands a provenance event (RQ2-1).',
});

export const LinkRiskControlSchema = z.object({
    controlId: z.string().min(1, 'controlId is required'),
}).strip().openapi('RiskControlLinkRequest', {
    description: 'Body for linking an existing control to this risk (mitigation mapping).',
});

// ─── Risk Status & Mapping ───


export const SetRiskStatusSchema = z.object({
    // MITIGATED was missing until 2026-08-05 while it existed in the Prisma
    // RiskStatus enum, in BulkRiskStatusSchema, and in RISK_STATUS_VALUES —
    // which is what builds the detail page's status combobox. So the option
    // was offered, PATCHing it 400'd, and the identical transition succeeded
    // via bulk-select. Keep this list in step with BulkRiskStatusSchema; the
    // two are asserted equal in tests/unit/risk-status-enum-parity.test.ts.
    status: z.enum(['OPEN', 'MITIGATING', 'MITIGATED', 'ACCEPTED', 'CLOSED']),
}).strip().openapi('RiskSetStatusRequest', {
    description: 'Lifecycle transition for a risk. The five states form an open lattice; closed risks remain queryable via includeDeleted=true.',
});

export const MapRiskControlSchema = z.object({
    controlId: z.string().min(1, 'controlId is required'),
}).strip().openapi('RiskControlMapRequest', {
    description: 'Body for mapping a control to a risk (alternative endpoint to RiskControlLinkRequest; same shape, different surface).',
});

export const MapControlAssetSchema = z.object({
    assetId: z.string().min(1, 'assetId is required'),
}).strip().openapi('ControlAssetMapRequest', {
    description: 'Body for mapping an asset to a control (declares the asset is in scope for this control).',
});

// ─── Controls ───

export const CreateControlSchema = z.object({
    code: z.string().optional().nullable(),
    annexId: z.string().optional().nullable(),
    name: z.string().min(1, 'Name is required'),
    category: z.string().optional().nullable(),
    status: z.enum(['NOT_STARTED', 'IN_PROGRESS', 'IMPLEMENTED', 'NEEDS_REVIEW']).optional().default('NOT_STARTED'),
    frequency: z.enum(['AD_HOC', 'DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUALLY']).optional().nullable(),
    ownerUserId: z.string().optional().nullable(),
    evidenceSource: z.enum(['MANUAL', 'INTEGRATION']).optional().nullable(),
    automationKey: z.string().optional().nullable(),
    automationType: z.enum(['AUTOMATED', 'MANUAL', 'IT_DEPENDENT_MANUAL']).optional().nullable(),
    mitigationType: z.enum(['PREVENTIVE', 'DETECTIVE', 'DETERRENT', 'CORRECTIVE', 'COMPENSATING']).optional().nullable(),
    // createControl has always DECLARED and WRITTEN these three
    // (mutations.ts:33-35 -> :68-70), but they were missing here — and this
    // schema ends in .strip(), so POST /controls removed them before the
    // usecase ever saw them. The caller got a 201 with objective: null and
    // no warning. agent-proposals.ts parses through this schema too, so
    // AI-proposed controls lost them as well. Shapes match
    // UpdateControlSchema.
    objective: z.string().optional().nullable(),
    successCriteria: z.string().optional().nullable(),
    testingMethodology: z.string().optional().nullable(),
    isCustom: z.boolean().optional().default(true),
// .strict(), not .strip(): an undeclared field is a 400, not a silent drop.
// This schema dropped objective/successCriteria/testingMethodology for
// months while createControl wrote them — callers got a 201 with
// objective: null and no signal at all. Strict turns that class of drift
// into an immediate, attributable failure.
}).strict().openapi('ControlCreateRequest', {
    description: 'Payload for creating a control. Status defaults to NOT_STARTED. annexId references the framework annex catalogue (e.g. ISO 27001:2022 A.5.1). Custom controls (isCustom=true) are tenant-specific; framework-shipped controls install via the templates endpoint instead.',
});

export const UpdateControlSchema = z.object({
    name: z.string().min(1).optional(),
    code: z.string().optional().nullable(),
    // Internal-controls fields — Overview (objective, successCriteria) + Tests
    // (testingMethodology).
    objective: z.string().optional().nullable(),
    successCriteria: z.string().optional().nullable(),
    testingMethodology: z.string().optional().nullable(),
    category: z.string().optional().nullable(),
    frequency: z.enum(['AD_HOC', 'DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUALLY']).optional().nullable(),
    evidenceSource: z.enum(['MANUAL', 'INTEGRATION']).optional().nullable(),
    automationKey: z.string().optional().nullable(),
    automationType: z.enum(['AUTOMATED', 'MANUAL', 'IT_DEPENDENT_MANUAL']).optional().nullable(),
    mitigationType: z.enum(['PREVENTIVE', 'DETECTIVE', 'DETERRENT', 'CORRECTIVE', 'COMPENSATING']).optional().nullable(),
    // RQ3-8 — annual cost in the tenant's currency. Float (matches
    // the existing Risk money-field pattern); null clears the price.
    annualCost: z.number().nonnegative().optional().nullable(),
    // Declared operating effectiveness 0–100 — the ROI/residual fallback when a
    // control has no measured test history (measured pass rate wins otherwise).
    effectiveness: z.number().int().min(0).max(100).optional().nullable(),
// .strict() — see CreateControlSchema. Every field the three write
// surfaces send is declared above; an undeclared one now fails loudly
// instead of vanishing between the request and the usecase.
}).strict().openapi('ControlUpdateRequest', {
    description: 'Partial update for a control. Status, applicability, and owner have dedicated focused endpoints; this body covers descriptive metadata only.',
});

export const SetControlStatusSchema = z.object({
    // The six the detail dropdown offers (page.tsx builds them from
    // buildControlStatusLabels). This accepted only four until 2026-08-06,
    // so selecting PLANNED or IMPLEMENTING returned 400 invalid_enum_value
    // from a control the UI presented as selectable.
    //
    // NOT_APPLICABLE is excluded here for the same reason as the bulk
    // schema: it is owned by the applicability action, which carries the
    // justification and the audit trail. With that one exclusion these two
    // enums are now identical, so all three status write paths agree.
    status: z.enum([
        'NOT_STARTED',
        'PLANNED',
        'IN_PROGRESS',
        'IMPLEMENTING',
        'IMPLEMENTED',
        'NEEDS_REVIEW',
    ]),
}).strip().openapi('ControlSetStatusRequest', {
    description: 'Lifecycle transition for a control. NEEDS_REVIEW signals a control whose evidence has lapsed or whose owner was removed.',
});

export const SetControlApplicabilitySchema = z.object({
    applicability: z.enum(['APPLICABLE', 'NOT_APPLICABLE']),
    justification: z.string().optional().nullable().default(null),
}).strip().openapi('ControlSetApplicabilityRequest', {
    description: 'Statement-of-applicability flag for a control. NOT_APPLICABLE controls are excluded from coverage metrics and audit packs but remain queryable.',
});

export const SetControlOwnerSchema = z.object({
    ownerUserId: z.string().nullable(),
}).strip().openapi('ControlSetOwnerRequest', {
    description: 'Reassign or unassign a control owner. Pass null to clear the owner; pass a userId to assign.',
});

export const AddContributorSchema = z.object({
    userId: z.string().min(1, 'userId is required'),
}).strip().openapi('ContributorAddRequest', {
    description: 'Add a user as a contributor to a control. Contributors get write access to the control without being the canonical owner.',
});

export const LinkEvidenceSchema = z.object({
    kind: z.enum(['FILE', 'LINK', 'INTEGRATION_RESULT']),
    fileId: z.string().optional().nullable(),
    url: httpUrl().optional().nullable(),
    note: z.string().optional().nullable(),
}).strip().openapi('EvidenceLinkRequest', {
    description: 'Attach evidence to a control. LINK kinds carry a URL and create a DRAFT evidence-library record of type LINK, joined to the control and titled by the note, or by the URL when there is none; the response is that record. FILE kinds reference an uploaded FileRecord by `fileId` (required) and are joined to the control as an evidence-library record: the live record that already holds that file when there is one, otherwise a new DRAFT record of type FILE titled by the note, or by the file name when there is none; the response is that record. A file the evidence upload would refuse (type, size, found infected before) or that is not stored is refused. INTEGRATION_RESULT kinds are emitted by automation runs.',
});

export const InstallTemplatesSchema = z.object({
    templateIds: z.array(z.string().min(1)).min(1, 'At least one template ID is required'),
}).strip().openapi('ControlTemplatesInstallRequest', {
    description: 'Install one or more framework-shipped control templates into the tenant. Idempotent — re-installing an already-installed template is a no-op.',
});

export const MapRequirementSchema = z.object({
    requirementId: z.string().min(1, 'requirementId is required'),
}).strip().openapi('ControlRequirementMapRequest', {
    description: 'Map a framework requirement to a control (e.g. asserting this control satisfies ISO 27001:2022 A.5.1).',
});

export const SetApplicabilitySchema = z.object({
    applicability: z.enum(['APPLICABLE', 'NOT_APPLICABLE']),
    justification: z.string().optional().nullable(),
}).strip().refine(
    (data) => data.applicability === 'APPLICABLE' || (data.justification && data.justification.trim().length > 0),
    { message: 'Justification is required when marking a control as Not Applicable', path: ['justification'] }
);

// ─── Policies ───

export const CreatePolicySchema = z.object({
    title: z.string().min(1, 'Title is required'),
    description: z.string().optional().nullable(),
    category: z.string().optional().nullable(),
    ownerUserId: z.string().optional().nullable(),
    reviewFrequencyDays: z.coerce.number().int().min(1).optional().nullable(),
    language: z.string().optional().nullable(),
    content: z.string().optional().nullable(), // initial content
    contentType: z.enum(['MARKDOWN', 'HTML']).optional(), // initial-version editor mode (Prompt-3.3)
    templateId: z.string().optional().nullable(), // create from template
}).strip().openapi('PolicyCreateRequest', {
    description: 'Create a policy. content (initial Markdown) AND templateId are optional but mutually exclusive — pass content for a from-scratch policy, templateId to spawn from a framework template. The first PolicyVersion is created server-side.',
});

export const UpdatePolicyMetadataSchema = z.object({
    title: z.string().min(1).optional(),
    description: z.string().optional().nullable(),
    category: z.string().optional().nullable(),
    ownerUserId: z.string().optional().nullable(),
    reviewFrequencyDays: z.coerce.number().int().min(1).optional().nullable(),
    nextReviewAt: z.string().optional().nullable(),
    language: z.string().optional().nullable(),
}).strip().openapi('PolicyMetadataUpdateRequest', {
    description: 'Update policy metadata only — title, owner, review cadence. Content edits go through the policy-version endpoint.',
});

export const CreatePolicyVersionSchema = z.object({
    contentType: z.enum(['MARKDOWN', 'HTML', 'EXTERNAL_LINK']),
    contentText: z.string().optional().nullable(),
    externalUrl: httpUrl().optional().nullable(),
    changeSummary: z.string().optional().nullable(),
    /**
     * Save as a PROPOSAL rather than demoting the live policy.
     *
     * Creating a version on a PUBLISHED/APPROVED policy normally moves it back
     * to DRAFT — which withdraws it: `attestPolicy` requires PUBLISHED, so
     * every outstanding acknowledgement stops being possible. The usecase has
     * always supported `proposeOnly` to avoid exactly that (the SharePoint
     * pull uses it so an external edit never un-publishes a live policy), but
     * it was reachable only by calling the usecase directly — the HTTP schema
     * stripped it, so the UI could not ask for it.
     */
    proposeOnly: z.boolean().optional(),
}).strip().openapi('PolicyVersionCreateRequest', {
    description: 'Create a new draft version of a policy. contentText is required for MARKDOWN/HTML; externalUrl is required for EXTERNAL_LINK. contentText is sanitized + encrypted at rest. Set proposeOnly to save as a proposal without demoting a live PUBLISHED/APPROVED policy.',
});

export const RequestApprovalSchema = z.object({
    versionId: z.string().min(1, 'versionId is required'),
}).strip().openapi('PolicyApprovalRequestRequest', {
    description: 'Request approval for a draft policy version. Routes through the configured approver chain.',
});

export const DecideApprovalSchema = z.object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    comment: z.string().optional().nullable(),
}).strip().openapi('PolicyApprovalDecideRequest', {
    description: 'Approver decision on a pending policy version. Rejection requires no comment per spec but operators are encouraged to provide one.',
});

export const PublishPolicySchema = z.object({
    versionId: z.string().min(1, 'versionId is required'),
    // Emergency publish-bypass: a non-empty reason publishes a version that is
    // NOT APPROVED, recording a POLICY_PUBLISH_BYPASS audit row. Admin-only
    // (the usecase gates on canAdmin).
    bypassApprovalReason: z.string().trim().min(1).max(1000).optional(),
}).strip().openapi('PolicyPublishRequest', {
    description: 'Promote an approved policy version to PUBLISHED. Only one published version per policy at a time; the previous published version is archived. An admin may supply bypassApprovalReason to publish an un-approved version (audited).',
});

// ─── Evidence ───


// Shared internal base — no .openapi() metadata, so derived schemas
// (e.g. CreateEvidenceFormSchema) don't inherit a colliding component
// id. zod 4's metadata system propagates `.openapi(id)` through
// `.extend()` whereas zod 3 dropped it; building both schemas from
// this base prevents a duplicate-component-id collision in the
// OpenAPI document.
const _CreateEvidenceBase = z.object({
    // EP-3 — evidence↔control is many-to-many. `controlIds` creates ONE
    // Evidence + N EvidenceControlLink rows. `controlId` is retained for
    // backward-compat (wrapped into `[controlId]` at the usecase boundary).
    controlId: z.string().optional().nullable(),
    controlIds: z.array(z.string().min(1)).max(100).optional(),
    // The database's `EvidenceType` is FILE | LINK | TEXT. SCREENSHOT was
    // accepted here and then failed the insert with a 500.
    type: z.enum(['TEXT', 'FILE', 'LINK']).optional().default('TEXT'),
    title: z.string().min(1, 'Title is required'),
    content: z.string().optional(),
    fileName: z.string().optional().nullable(),
    fileSize: z.coerce.number().optional().nullable(),
    category: z.string().optional().nullable(),
    // #5018 — what the evidence shows and why it supports its controls.
    // Plain text, sanitised and null-coerced at the usecase boundary.
    description: z.string().max(EVIDENCE_DESCRIPTION_MAX).optional().nullable(),
    // B8 follow-up — free-text folder label, capped at 120 chars to
    // match VendorDocument.folder. Sanitised + null-coerced at the
    // usecase boundary.
    folder: z.string().max(120).optional().nullable(),
    owner: z.string().optional().nullable(),          // Legacy free-text
    ownerUserId: z.string().optional().nullable(),    // Real user reference (preferred)
    reviewCycle: z.string().optional().nullable(),
    nextReviewDate: z.string().optional().nullable(),
});

export const CreateEvidenceSchema = _CreateEvidenceBase.strip().openapi('EvidenceCreateRequest', {
    description: 'Create an evidence record. type=FILE expects a paired multipart upload via /evidence/uploads; type=TEXT/LINK can use this JSON body directly: content is the note for TEXT and the URL for LINK.',
});

export const CreateEvidenceFormSchema = _CreateEvidenceBase.extend({
    file: z.any().optional(), // File object caught from FormData
}).strip();

export const UpdateEvidenceSchema = z.object({
    title: z.string().min(1).optional(),
    // `null` clears a TEXT note; a LINK cannot lose its URL (400).
    content: z.string().optional().nullable(),
    // EP-3 — multi-select control association. When present, the edit
    // reconciles EvidenceControlLink rows to exactly this set (adds/removes
    // links rather than moving the record). Omitted ⇒ links untouched.
    controlIds: z.array(z.string().min(1)).max(100).optional(),
    category: z.string().optional().nullable(),
    // #5018 — three-state like `category`: omitted = untouched, null = cleared.
    description: z.string().max(EVIDENCE_DESCRIPTION_MAX).optional().nullable(),
    // B8 follow-up — folder is editable post-create so a tenant
    // can re-organise their evidence library after the fact.
    folder: z.string().max(120).optional().nullable(),
    owner: z.string().optional().nullable(),          // Legacy free-text
    ownerUserId: z.string().optional().nullable(),    // Real user reference (preferred)
    reviewCycle: z.string().optional().nullable(),
    nextReviewDate: z.string().optional().nullable(),
    // Tags — the second organisation dimension beside `folder`. When
    // present the edit reconciles EvidenceTag rows to exactly this set;
    // omitted ⇒ tags untouched (same three-state contract as controlIds).
    tags: z.array(z.string().min(1).max(40)).max(50).optional(),
}).strip().openapi('EvidenceUpdateRequest', {
    description: 'Partial update for an evidence record (metadata only — file content is immutable post-upload).',
});

export const EvidenceReviewSchema = z.object({
    action: z.enum(['SUBMITTED', 'APPROVED', 'REJECTED']),
    comment: z.string().optional().nullable(),
    // `reviewMarker` as the evidence list or record returned it.
    reviewMarker: z.string().max(128).optional(),
}).strip().openapi('EvidenceReviewRequest', {
    description: 'Lifecycle transition for an evidence record. SUBMITTED is the request-for-review state; APPROVED/REJECTED are reviewer decisions. Send the `reviewMarker` the record carried when it was read: a decision on content that has changed since is refused with 409.',
});

// EP-3 — link/unlink an existing Evidence record to/from a control from the
// evidence library (creates/removes one EvidenceControlLink row).
export const LinkEvidenceControlSchema = z.object({
    controlId: z.string().min(1, 'controlId is required'),
}).strip().openapi('EvidenceControlLinkRequest', {
    description: 'Associate an existing evidence record with a control. Creates one EvidenceControlLink; idempotent on the (evidence, control) pair.',
});

// ─── Findings ───

const FindingCreateFieldsSchema = z.object({
    auditId: z.string().optional().nullable(),
    // Prisma enums, as `AssetType` above (#5181, #5316): a free string passed
    // here and failed at the driver — a 500 for what is a 400.
    severity: z.nativeEnum(FindingSeverity, { message: 'Severity is required' }),
    // A Prisma enum, as `AssetType` above (#5181): a free string let
    // audit-prep propose findings typed 'Coverage Gap', which passed here and
    // failed at the driver when a person approved them.
    type: z.nativeEnum(FindingType, { message: 'Type is required' }),
    title: z.string().min(1, 'Title is required'),
    description: z.string().optional(),
    rootCause: z.string().optional().nullable(),
    correctiveAction: z.string().optional().nullable(),
    // Analyst notes / commentary (encrypted at rest).
    analysis: z.string().max(20000).optional().nullable(),
    owner: z.string().optional().nullable(),
    // Assignee — a tenant member id (validated server-side).
    assigneeUserId: z.string().optional().nullable(),
    // The control the finding is raised against.
    controlId: z.string().optional().nullable(),
    // A compensating control that mitigates the finding.
    compensatingControlId: z.string().optional().nullable(),
    // Risks this finding implicates (many-to-many).
    riskIds: z.array(z.string()).max(100).optional(),
    dueDate: z.string().optional().nullable(),
});

/**
 * Creating a finding over HTTP. It carries NO provenance (`sourceKind` /
 * `sourceRef`): those tag findings a system materializer raises, and the
 * materializers dedupe on the pair, so a person who could set it could
 * pre-empt the finding a scanner would raise. A body that sends them has them
 * stripped. Materializers pass provenance to `createFinding` in code.
 */
export const CreateFindingSchema = FindingCreateFieldsSchema.strip().openapi('FindingCreateRequest', {
    description: 'Create an audit finding. auditId is optional — findings can be raised independently of an audit cycle. description, rootCause + analysis are encrypted at rest. assigneeUserId / controlId / compensatingControlId / riskIds are validated against the tenant.',
});

/**
 * Provenance a system materializer stamps on the finding it raises (e.g.
 * sourceKind='NIS2_SELF_ASSESSMENT', sourceRef=<questionId>), so it can dedupe
 * and reconcile. Never accepted from an HTTP body.
 */
export const FindingProvenanceSchema = z.object({
    sourceKind: z.string().max(64).optional().nullable(),
    sourceRef: z.string().max(256).optional().nullable(),
});

/**
 * A FINDING agent proposal's payload: the create fields plus provenance. The
 * auditor's procedures and a dissenting workpaper review raise their findings
 * as proposals, and a person approves each one, so the payload keeps the tag.
 */
export const ProposedFindingSchema = FindingCreateFieldsSchema.extend(FindingProvenanceSchema.shape).strip();

/** What `createFinding` accepts: the create fields and, from code, provenance. */
export type CreateFindingInput = z.infer<typeof ProposedFindingSchema>;

export const UpdateFindingSchema = z.object({
    severity: z.nativeEnum(FindingSeverity).optional(),
    type: z.nativeEnum(FindingType).optional(),
    title: z.string().min(1).optional(),
    description: z.string().optional(),
    rootCause: z.string().optional().nullable(),
    correctiveAction: z.string().optional().nullable(),
    analysis: z.string().max(20000).optional().nullable(),
    owner: z.string().optional().nullable(),
    assigneeUserId: z.string().optional().nullable(),
    controlId: z.string().optional().nullable(),
    compensatingControlId: z.string().optional().nullable(),
    riskIds: z.array(z.string()).max(100).optional(),
    dueDate: z.string().optional().nullable(),
    status: z.enum(['OPEN', 'IN_PROGRESS', 'READY_FOR_VERIFICATION', 'CLOSED']).optional(),
    verificationNotes: z.string().optional().nullable(),
}).strip().openapi('FindingUpdateRequest', {
    description: 'Partial update for a finding — including lifecycle transitions and verification notes. Relation fields (assignee/control/compensating/risks) are validated against the tenant; riskIds is a full replace.',
});

// ─── Finding review track (#6036) ───

export const ReviewFindingSchema = z
    .object({
        decision: z.enum(['APPROVE', 'RETURN']),
        notes: z.string().max(10_000).optional().nullable(),
    })
    .strict()
    .openapi('FindingReviewRequest', {
        description:
            "The audit team's review of a prepared finding: APPROVE marks it Reviewed; RETURN sends it back to Draft and needs notes. The reviewer is never the preparer or the assignee.",
    });

export const FindingTextSchema = z
    .object({
        title: z.string().min(1).max(500).optional(),
        description: z.string().max(20_000).optional(),
        type: z.nativeEnum(FindingType).optional(),
        severity: z.nativeEnum(FindingSeverity).optional(),
    })
    .strict()
    .openapi('FindingTextUpdateRequest', {
        description:
            "A finding's text and nothing else. The Auditor changes only findings it raised; nobody changes a prepared or reviewed finding's text.",
    });

// ─── Audits ───

const ChecklistUpdateSchema = z.object({
    id: z.string().min(1),
    // Only a recordable result (#6035). A stored value nothing may yet write
    // (`NOT_APPLICABLE`, deploy 1 of 2) is refused here with a 400.
    result: z.enum(RECORDABLE_CHECKLIST_RESULTS).optional().nullable(),
    notes: z.string().optional().nullable(),
}).strip();

export const CreateAuditSchema = z.object({
    title: z.string().min(1, 'Title is required'),
    scope: z.string().optional(),
    criteria: z.string().optional().nullable(),
    schedule: z.string().optional().nullable(),
    auditors: z.string().optional().nullable(),
    auditees: z.string().optional().nullable(),
    departments: z.string().optional().nullable(),
    // B8 — optional Framework.key the audit assesses. Capped at 60
    // chars to match the canonical Framework.key length budget.
    frameworkKey: z.string().max(60).optional().nullable(),
    // feat/audit-cycle-unify — optional AuditCycle this fieldwork audit
    // belongs to (validated against the tenant server-side). NULL =
    // standalone audit with no cycle.
    auditCycleId: z.string().optional().nullable(),
    generateChecklist: z.boolean().optional(),
}).strip().openapi('AuditCreateRequest', {
    description: 'Create an audit cycle. frameworkKey links the audit to a compliance framework. auditCycleId attaches the audit as fieldwork within an existing AuditCycle (optional). generateChecklist=true seeds the audit with checklist items derived from the in-scope frameworks.',
});

export const UpdateAuditSchema = z.object({
    title: z.string().min(1).optional(),
    scope: z.string().optional(),
    criteria: z.string().optional().nullable(),
    status: z.enum(['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']).optional(),
    auditors: z.string().optional().nullable(),
    auditees: z.string().optional().nullable(),
    // These four were accepted on create and then unreachable forever: the
    // update schema omitted them, `.strip()` discarded them silently (no 400
    // to notice), and there is no other write path. A typo'd audit date or a
    // wrong framework meant deleting the audit and starting again. Same
    // shapes as CreateAuditSchema — the field is the field either way.
    schedule: z.string().optional().nullable(),
    departments: z.string().optional().nullable(),
    frameworkKey: z.string().max(60).optional().nullable(),
    auditCycleId: z.string().optional().nullable(),
    checklistUpdates: z.array(ChecklistUpdateSchema).optional(),
}).strip().openapi('AuditUpdateRequest', {
    description: 'Update an audit including status transitions, scheduling/scope metadata (schedule, departments, frameworkKey, auditCycleId) and checklist-row updates (per-row result + notes via checklistUpdates). auditCycleId is validated against the tenant; null detaches the audit from its cycle.',
});

// ─── Tasks (Unified Work Items) ───

/**
 * A due-date on the wire is EITHER a calendar date (`YYYY-MM-DD`) or a full
 * ISO-8601 timestamp.
 *
 * `z.string().datetime()` alone is wrong here: the shared DatePicker
 * serialises with `toYMD()`, whose documented wire format is `YYYY-MM-DD`,
 * so a bare `.datetime()` would 400 every due-date the UI sets. A bare
 * `z.string()` is the other extreme — it lets garbage reach `new Date(...)`
 * and surface as a 500. This accepts exactly the two shapes actually sent
 * and rejects everything else at the boundary.
 */
const isoDateOrDateTime = z
    .string()
    .refine(
        (v) =>
            (/^\d{4}-\d{2}-\d{2}$/.test(v) || /^\d{4}-\d{2}-\d{2}T/.test(v)) &&
            !Number.isNaN(Date.parse(v)),
        { message: 'Must be a YYYY-MM-DD date or an ISO-8601 date-time' },
    );

/**
 * `Task.metadataJson` — the subtype-attribute bag for the unified work-item
 * model. **This is a deliberate open extension point, not accidental sprawl.**
 *
 * `Task` unifies five `TaskType` values (TASK / AUDIT_FINDING /
 * CONTROL_GAP / INCIDENT / IMPROVEMENT). Attributes that apply to only some of
 * them live here rather than as columns that would be NULL on every other row.
 * Migration `20260310191803_unified_task_model` established this: it folded
 * `Issue` into `Task` and demoted six Issue-only columns
 * (`findingSource`, `controlGapType`, `remediationPlan`, `reporterUserId`,
 * `remediationOwnerUserId`, `remediationDueAt`) into this bag, dropping the
 * `FindingSource` / `ControlGapType` enum types outright.
 *
 * **Promotion criterion — when a key EARNS a real column.** The bar is
 * *relational integrity*, not mere popularity. `findingId` was promoted (TP-3)
 * because it needed a foreign key with `onDelete: SetNull`, a
 * `[tenantId, findingId]` index, and a reconciliation lookup that closes the
 * finding when the task terminates. A key that is only ever displayed —
 * never a `where`, `orderBy`, `select` target or join — does NOT qualify;
 * promoting it re-litigates the 2026-03-10 demotion and adds a mostly-NULL
 * column to a hot table. `findingSource` / `controlGapType` are exactly that
 * case: their sole consumer is a display block on the task detail page.
 *
 * **What is enforced here.** The bag stays open, but bounded. Values are
 * scalars only — a nested object or array is rejected — so an untrusted
 * client cannot persist an arbitrarily deep or large blob into a tenant row
 * through the public task API. Key count, key length and string length are all
 * capped. Server-side materializers (audit checklist, NIS2 readiness/gap,
 * gap assignment) call `createTask` directly and are not bound by this
 * boundary schema; it governs request bodies.
 */
export const TASK_METADATA_MAX_KEYS = 32;
export const TASK_METADATA_MAX_KEY_LENGTH = 64;
export const TASK_METADATA_MAX_VALUE_LENGTH = 2048;

const TaskMetadataValueSchema = z.union([
    z.string().max(TASK_METADATA_MAX_VALUE_LENGTH),
    z.number(),
    z.boolean(),
    z.null(),
]);

export const TaskMetadataSchema = z
    .record(
        z.string().min(1).max(TASK_METADATA_MAX_KEY_LENGTH),
        TaskMetadataValueSchema,
    )
    .refine((m) => Object.keys(m).length <= TASK_METADATA_MAX_KEYS, {
        message: `metadataJson accepts at most ${TASK_METADATA_MAX_KEYS} keys`,
    });

export const CreateTaskSchema = z.object({
    title: z.string().min(1).max(500),
    type: z.enum(['AUDIT_FINDING', 'CONTROL_GAP', 'INCIDENT', 'IMPROVEMENT', 'TASK']).optional().default('TASK'),
    description: z.string().max(10000).nullable().optional(),
    severity: z.enum(['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
    priority: z.enum(['P0', 'P1', 'P2', 'P3']).optional(),
    // Where the task came from. A request says a person or a connected system
    // raised it; every other `TaskSource` names one of the product's own
    // producers, which call `createTask` directly, and two of those decide
    // what completing the task writes (`domain/task-completion-targets.ts`).
    source: z.enum(['MANUAL', 'INTEGRATION']).optional(),
    dueAt: isoDateOrDateTime.nullable().optional(),
    assigneeUserId: z.string().nullable().optional(),
    reviewerUserId: z.string().nullable().optional(),
    controlId: z.string().nullable().optional(),
    // Was absent, so `.strip()` silently dropped it and `findingId` was a
    // dead parameter on the API path even though `createTask` accepts it
    // and the repository writes it. Tenant-validated in the usecase
    // (`assertRefInTenant`) now that a request body can set it.
    findingId: z.string().nullable().optional(),
    metadataJson: TaskMetadataSchema.optional(),
}).strip().openapi('TaskCreateRequest', {
    description: 'Create a task (unified work-item type covering audit findings, control gaps, incidents, improvements, and ad-hoc tasks). The type discriminator gates which UI surfaces this work item appears in. Completing a task closes the finding it points at (findingId) and, for a CONTROL_GAP, stamps its control (controlId) as tested, so setting either also needs the permission to edit that record.',
});

export const UpdateTaskSchema = z.object({
    title: z.string().min(1).max(500).optional(),
    description: z.string().max(10000).nullable().optional(),
    type: z.enum(['TASK', 'AUDIT_FINDING', 'CONTROL_GAP', 'INCIDENT', 'IMPROVEMENT']).optional(),
    severity: z.enum(['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
    priority: z.enum(['P0', 'P1', 'P2', 'P3']).optional(),
    dueAt: isoDateOrDateTime.nullable().optional(),
    controlId: z.string().nullable().optional(),
    reviewerUserId: z.string().nullable().optional(),
    metadataJson: TaskMetadataSchema.optional(),
}).strip().openapi('TaskUpdateRequest', {
    description: 'Partial update for a task. Status changes and assignment go through their own focused endpoints. An edit that points the task at a control or finding its completion will change also needs the permission to edit that record.',
});

export const SetTaskStatusSchema = z.object({
    status: z.enum(['OPEN', 'TRIAGED', 'IN_PROGRESS', 'IN_REVIEW', 'BLOCKED', 'RESOLVED', 'CLOSED', 'CANCELED']),
    resolution: z.string().max(5000).nullable().optional(),
}).strip().openapi('TaskSetStatusRequest', {
    description: 'Lifecycle transition for a task. resolution is required (by convention) when moving to RESOLVED/CLOSED to provide context for the audit trail.',
});

export const SetTaskChecklistItemSchema = z.object({
    done: z.boolean(),
}).strip().openapi('TaskChecklistItemSetRequest', {
    description: 'Mark one checklist step of a task done or not done. The step is addressed by its id in the path; its text is the template\'s and cannot be changed here. Returns the whole checklist after the change.',
});

export const AssignTaskSchema = z.object({
    assigneeUserId: z.string().nullable(),
}).strip().openapi('TaskAssignRequest', {
    description: 'Reassign or unassign a task. Pass null to clear the assignee.',
});

export const LinkTaskEvidenceSchema = z.object({
    url: httpUrl().max(2000),
    note: z.string().max(2000).nullable().optional(),
}).strip().openapi('TaskEvidenceLinkRequest', {
    description: 'Attach a URL as evidence on a task. File uploads use the multipart /evidence/uploads endpoint with a taskId.',
});

export const LinkRiskEvidenceSchema = z.object({
    url: httpUrl().max(2000),
    note: z.string().max(2000).nullable().optional(),
}).strip().openapi('RiskEvidenceLinkRequest', {
    description: 'Attach a URL as evidence on a risk. File uploads use the multipart /evidence/uploads endpoint with a riskId.',
});

export const LinkAssetEvidenceSchema = z.object({
    url: httpUrl().max(2000),
    note: z.string().max(2000).nullable().optional(),
}).strip().openapi('AssetEvidenceLinkRequest', {
    description: 'Attach a URL as evidence on an asset. File uploads use the multipart /evidence/uploads endpoint with an assetId.',
});

export const AddTaskLinkSchema = z.object({
    entityType: z.enum(['CONTROL', 'FRAMEWORK_REQUIREMENT', 'RISK', 'ASSET', 'POLICY', 'EVIDENCE', 'FILE', 'AUDIT_PACK', 'VENDOR', 'INCIDENT']),
    entityId: z.string().min(1),
    relation: z.enum(['RELATES_TO', 'EVIDENCE_FOR', 'BLOCKED_BY', 'CAUSED_BY', 'MITIGATED_BY']).optional(),
}).strip().openapi('TaskLinkAddRequest', {
    description: 'Link a task to another domain entity. The relation field captures semantic intent for downstream traceability views.',
});

export const AddTaskCommentSchema = z.object({
    body: z.string().min(1).max(10000),
}).strip().openapi('TaskCommentAddRequest', {
    description: 'Append a comment to a task. body is sanitized server-side (rich-text allowlist) and encrypted at rest (Epic B field-encryption manifest).',
});

// ─── Comments (#6037) ───

/** The kinds of item a comment is on: `COMMENT_TARGET_TYPES` in `@/lib/comments/comment-rules`. */
const CommentTargetTypeSchema = z.enum(['CONTROL', 'EVIDENCE', 'FINDING', 'AUDIT_CHECKLIST_ITEM', 'EVIDENCE_REQUEST']);

export const CommentListQuerySchema = z
    .object({
        targetType: CommentTargetTypeSchema,
        targetId: z.string().min(1).max(64),
    })
    .strict();

export const AddCommentSchema = z
    .object({
        targetType: CommentTargetTypeSchema,
        targetId: z.string().min(1).max(64),
        body: z.string().min(1).max(10000),
        parentId: z.string().min(1).max(64).nullish(),
    })
    .strict()
    .openapi('CommentAddRequest', {
        description:
            'Comment on a control, evidence, a finding or an audit checklist item, or reply in a thread (parentId). The body is sanitised server-side and encrypted at rest; it is never written to an audit row or a notification.',
    });

export const EditCommentSchema = z
    .object({ body: z.string().min(1).max(10000) })
    .strict()
    .openapi('CommentEditRequest', { description: "The author's new text for their own comment." });

// ─── Evidence requests (auditor step 9, #6038) ───

const EvidenceRequestStatusSchema = z.enum(['DRAFT', 'OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED', 'CANCELLED']);
const EvidenceRequestPeopleSchema = z.array(z.string().min(1).max(64)).max(5);
/** A calendar day, `YYYY-MM-DD`; the request is due by the end of it (UTC). */
const EvidenceRequestDueSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish();
/** Infleqt Audit 4Ug: a value id per firm request field slot; null clears it, absent keeps it. */
const EvidenceRequestFirmFieldsSchema = z
    .object({
        '1': z.string().min(1).max(64).nullable().optional(),
        '2': z.string().min(1).max(64).nullable().optional(),
        '3': z.string().min(1).max(64).nullable().optional(),
    })
    .strict();

/** A list route's comma-separated values, each checked by `item`; at most 200. */
const commaList = <T extends z.ZodType<unknown, string>>(item: T) =>
    z
        .string()
        .min(1)
        .max(13_000)
        .transform((v) => v.split(','))
        .pipe(z.array(item).max(200));

/** Several audits and statuses at once, as a list past its cap asks for them (4UH); shared with the client's list. */
export const EvidenceRequestListNarrowingShape = {
    auditIds: commaList(z.string().min(1).max(64)).optional(),
    statuses: commaList(EvidenceRequestStatusSchema).optional(),
};

export const EvidenceRequestListQuerySchema = z
    .object({
        auditId: z.string().min(1).max(64).optional(),
        status: EvidenceRequestStatusSchema.optional(),
        ...EvidenceRequestListNarrowingShape,
        mine: z.enum(['REQUESTER', 'REQUESTEE']).optional(),
        overdue: z.enum(['true', 'false']).optional(),
        firmField1: z.string().min(1).max(64).optional(),
        firmField2: z.string().min(1).max(64).optional(),
        firmField3: z.string().min(1).max(64).optional(),
        /** Audit edition only (owner decision 168): refused elsewhere, never an empty list. */
        tag: z.string().min(1).max(80).optional(),
    })
    .strict();

/** A draft's release date (Infleqt Audit 4Uj): a calendar day and the opening's email choice. */
export const EvidenceRequestReleaseSchema = z
    .object({
        on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A release date is a day, YYYY-MM-DD.'),
        notifyByEmail: z.boolean(),
    })
    .strict();

/**
 * Infleqt Audit 4Ul — the firm's restrictions on the client, per request: each
 * switch named is set, a switch left out keeps its value (off on a new request).
 */
export const EvidenceRequestRestrictionsSchema = z
    .object({
        visibility: z.boolean().optional(),
        downloads: z.boolean().optional(),
        colleagues: z.boolean().optional(),
    })
    .strict();

export const CreateEvidenceRequestSchema = z
    .object({
        auditId: z.string().min(1).max(64),
        title: z.string().min(1).max(200),
        description: z.string().max(5000).nullish(),
        controlId: z.string().min(1).max(64).nullish(),
        auditChecklistItemId: z.string().min(1).max(64).nullish(),
        dueDate: EvidenceRequestDueSchema,
        requesterIds: EvidenceRequestPeopleSchema.optional(),
        requesteeIds: EvidenceRequestPeopleSchema.optional(),
        primaryRequesterId: z.string().min(1).max(64).nullish(),
        primaryRequesteeId: z.string().min(1).max(64).nullish(),
        open: z.boolean().optional(),
        notifyByEmail: z.boolean().optional(),
        firmFields: EvidenceRequestFirmFieldsSchema.optional(),
        tags: z.array(z.string().min(1).max(80)).max(10).optional(),
        release: EvidenceRequestReleaseSchema.nullish(),
        restrictions: EvidenceRequestRestrictionsSchema.optional(),
    })
    .strict()
    .openapi('EvidenceRequestCreateRequest', {
        description:
            'Request evidence from the client for an audit. The caller is always a requester; up to four more may be named, each doing audit fieldwork. Up to five requestees, each able to upload evidence, never a requester. Saved as a draft unless `open` is true; when opening, `notifyByEmail` emails the requestees. The rest is an audit firm\'s client workspace\'s only, refused elsewhere with a 403: `primaryRequesterId` and `primaryRequesteeId` choose the primary of each side, one of its people (the first of each side when absent); `tags` puts the firm\'s tags on it; `release`, on a draft, is the day (tomorrow or later) it opens by itself as the caller, with or without the opening email; `restrictions` restricts it on the client: `visibility` (only the client users asked see it), `downloads` (a client user downloads only the files they uploaded), `colleagues` (no client user adds colleagues).',
    });

export const UpdateEvidenceRequestSchema = z
    .object({
        title: z.string().min(1).max(200).optional(),
        description: z.string().max(5000).nullish(),
        controlId: z.string().min(1).max(64).nullish(),
        auditChecklistItemId: z.string().min(1).max(64).nullish(),
        dueDate: EvidenceRequestDueSchema,
        requesterIds: EvidenceRequestPeopleSchema.min(1).optional(),
        requesteeIds: EvidenceRequestPeopleSchema.optional(),
        primaryRequesterId: z.string().min(1).max(64).optional(),
        primaryRequesteeId: z.string().min(1).max(64).optional(),
        firmFields: EvidenceRequestFirmFieldsSchema.optional(),
        release: EvidenceRequestReleaseSchema.nullable().optional(),
        restrictions: EvidenceRequestRestrictionsSchema.optional(),
        expectedUpdatedAt: z.string().datetime().optional(),
    })
    .strict()
    .openapi('EvidenceRequestUpdateRequest', {
        description:
            'A requester changes a draft, open or returned request. Lists of people replace the stored ones. In an audit firm\'s client workspace, and refused elsewhere with a 403: `primaryRequesterId` / `primaryRequesteeId` move a side\'s primary to one of its people, and a side whose primary is removed takes the next person in order; `release`, on a draft, sets the day it opens by itself (null takes the date off); `restrictions` sets the switches it names on the client and keeps the others. `firmFields` sets the audit firm\'s request fields, a live value of each named field. `expectedUpdatedAt` is the `updatedAt` of the request the edit was made from: one changed since is refused with a 409 (`EVIDENCE_REQUEST_CHANGED`), and nothing is saved.',
    });

export const OpenEvidenceRequestsSchema = z
    .object({
        requestIds: z.array(z.string().min(1).max(64)).min(1).max(500),
        notifyByEmail: z.boolean(),
    })
    .strict()
    .openapi('EvidenceRequestOpenRequest', {
        description:
            'Open drafts of one audit. With `notifyByEmail`, each requestee gets one email listing every request this act opened for them.',
    });

export const SetEvidenceRequestReleaseSchema = z
    .object({
        requestIds: z.array(z.string().min(1).max(64)).min(1).max(500),
        release: EvidenceRequestReleaseSchema.nullable(),
    })
    .strict()
    .openapi('EvidenceRequestReleaseRequest', {
        description:
            'Audit firm client workspaces only. Give drafts of one audit a release date, all or none: each opens by itself from 08:00 on that day, as the caller, with or without the opening email. The caller must be able to open each draft now. `release: null` takes the dates off.',
    });

export const EvidenceRequestTransitionSchema = z
    .object({
        transition: z.enum(['SUBMIT', 'ACCEPT', 'RETURN', 'REOPEN', 'CANCEL']),
        reason: z.string().max(5000).nullish(),
        responseNote: z.string().max(5000).nullish(),
        expectedSubmittedAt: z.string().datetime().optional(),
    })
    .strict()
    .openapi('EvidenceRequestTransitionRequest', {
        description:
            'SUBMIT (a requestee), ACCEPT, RETURN, REOPEN or CANCEL (a requester). RETURN and REOPEN need a reason. Nobody accepts a response they submitted. `expectedSubmittedAt` is the `submittedAt` of the response the decision was made on: another response submitted since is refused with a 409 (`EVIDENCE_REQUEST_CHANGED`). ACCEPT needs it when the client provided any item (400 `SUBMISSION_NOT_NAMED` without it).',
    });

export const ImportEvidenceRequestsSchema = z
    .object({
        auditId: z.string().min(1).max(64),
        mode: z.enum(['DRAFT', 'OPEN']),
        notifyByEmail: z.boolean().default(false),
        rows: z
            .array(
                z
                    .object({
                        // Lengths are checked per row by the usecase, so one long
                        // title refuses its row, not the whole file.
                        title: z.string().max(2000),
                        description: z.string().max(20000).nullish(),
                        dueDate: z.string().max(32).nullish(),
                        controlCode: z.string().max(200).nullish(),
                        requesterEmails: z.array(z.string().max(320)).max(10).optional(),
                        requesteeEmails: z.array(z.string().max(320)).max(10).optional(),
                    })
                    .strict(),
            )
            .min(1)
            .max(500),
    })
    .strict()
    .openapi('EvidenceRequestImportRequest', {
        description:
            'Import evidence requests for one audit from parsed CSV rows, as drafts or opened. People are named by email; a control by its code. A title already in the audit is skipped. Each refused row is reported with a code; it never stops the others.',
    });

export const CopyEvidenceRequestsForwardSchema = z
    .object({
        fromAuditId: z.string().min(1).max(64),
        toAuditId: z.string().min(1).max(64),
        requestIds: z.array(z.string().min(1).max(64)).min(1).max(500),
        /** Infleqt Audit 4Uf: bring each request's template files along. On unless false. */
        copyTemplates: z.boolean().optional(),
    })
    .strict()
    .openapi('EvidenceRequestCopyForwardRequest', {
        description:
            "Infleqt Audit only: copy chosen evidence requests of a prior audit into another audit of the same workspace as drafts. Each draft keeps the title, description, the control while it exists, the people while they still qualify, and its template files unless copyTemplates is false. A title already in the audit is skipped.",
    });

export const EvidenceRequestExportQuerySchema = z.object({ auditId: z.string().min(1).max(64) }).strict();

export const LinkEvidenceToRequestSchema = z
    .object({ evidenceId: z.string().min(1).max(64) })
    .strict()
    .openapi('EvidenceRequestLinkRequest', { description: 'A requestee links evidence to an open or returned request.' });

/** Infleqt Audit 4Ue — the firm's note on a request; the usecase sanitises and bounds it. */
export const EvidenceRequestNoteSchema = z
    .object({ text: z.string().min(1).max(8000) })
    .strict()
    .openapi('EvidenceRequestNoteRequest', { description: 'Audit firm client workspaces only. A note the firm keeps on an evidence request; never shown to the client.' });

/** Infleqt Audit 4Ul — change a request's restrictions on the client from its page; at least one switch. */
export const SetEvidenceRequestRestrictionsSchema = EvidenceRequestRestrictionsSchema.refine(
    (r) => r.visibility !== undefined || r.downloads !== undefined || r.colleagues !== undefined,
    { message: 'Name at least one restriction to set.' },
).openapi('EvidenceRequestRestrictionsRequest', {
    description:
        "Audit firm client workspaces only. Whoever may edit the request sets its restrictions on the client, at any status before it is accepted: `visibility` (only the client users it is asked of see it), `downloads` (a client user downloads only the files they uploaded, and the firm's template files), `colleagues` (no client user adds colleagues; only the firm changes who it is asked of). A switch left out keeps its value.",
});

/** Infleqt Audit 4Uk — the caller's own bell for a request: ON, OFF or back to DEFAULT. */
export const EvidenceRequestBellSchema = z
    .object({ state: z.enum(['DEFAULT', 'ON', 'OFF']) })
    .strict()
    .openapi('EvidenceRequestBellRequest', {
        description:
            "Audit firm client workspaces only. The caller's own bell for an evidence request. ON: every step and comment; OFF: nothing from it; DEFAULT: the usual rules.",
    });

/** Infleqt Audit 4Uh — a tag typed on a request; the usecase trims, bounds and folds it. */
export const EvidenceRequestTagSchema = z
    .object({ label: z.string().min(1).max(80) })
    .strict()
    .openapi('EvidenceRequestTagRequest', { description: 'Audit firm client workspaces only. A tag the firm puts on an evidence request to sort its work; never shown to the client.' });

/** Infleqt Audit 4Uo — another request of this workspace to relate to one; firm only. */
export const EvidenceRequestRelationSchema = z
    .object({ requestId: z.string().min(1).max(64) })
    .strict()
    .openapi('EvidenceRequestRelationRequest', { description: 'Relate another evidence request of this workspace to this one; never shown to the client.' });

/** Infleqt Audit 4Up — find and replace across one audit's request titles and descriptions. */
const EvidenceRequestReplaceShape = {
    auditId: z.string().min(1).max(64),
    find: z.string().min(1).max(200),
    replacement: z.string().max(500),
    matchCase: z.boolean(),
    fields: z.array(z.enum(['title', 'description'])).min(1).max(2),
};

export const EvidenceRequestReplacePreviewSchema = z
    .object(EvidenceRequestReplaceShape)
    .strict()
    .openapi('EvidenceRequestReplacePreviewRequest', {
        description:
            "Infleqt Audit only: preview replacing a text, found literally (case ignored unless matchCase), in one audit's request titles and descriptions. Lists each request it occurs in, what it becomes and why one would be left as it is. Changes nothing.",
    });

export const EvidenceRequestReplaceSchema = z
    .object({
        ...EvidenceRequestReplaceShape,
        requests: z
            .array(z.object({ id: z.string().min(1).max(64), fingerprint: z.string().regex(/^[0-9a-f]{64}$/) }).strict())
            .min(1)
            .max(500),
    })
    .strict()
    .openapi('EvidenceRequestReplaceRequest', {
        description:
            'Infleqt Audit only: apply a previewed find and replace to the requests named, each with the fingerprint its preview gave. A request changed since, or one the caller may no longer edit, is reported skipped.',
    });

// ─── Task Bulk Actions ───

export const BulkTaskAssignSchema = z.object({
    taskIds: z.array(z.string().min(1)).min(1).max(100),
    assigneeUserId: z.string().nullable(),
}).strip();

export const BulkTaskStatusSchema = z.object({
    taskIds: z.array(z.string().min(1)).min(1).max(100),
    status: z.enum(['OPEN', 'TRIAGED', 'IN_PROGRESS', 'IN_REVIEW', 'BLOCKED', 'RESOLVED', 'CLOSED', 'CANCELED']),
    resolution: z.string().max(5000).optional(),
}).strip();

export const BulkTaskDueDateSchema = z.object({
    taskIds: z.array(z.string().min(1)).min(1).max(100),
    dueAt: isoDateOrDateTime.nullable(),
}).strip();

// ─── Asset bulk actions (canonical BulkActionBar rollout) ───

export const BulkAssetStatusSchema = z.object({
    assetIds: z.array(z.string().min(1)).min(1).max(100),
    status: z.enum(['ACTIVE', 'RETIRED']),
}).strip();

export const BulkAssetAssignSchema = z.object({
    assetIds: z.array(z.string().min(1)).min(1).max(100),
    ownerUserId: z.string().nullable(),
}).strip();

// ─── Risk bulk actions (canonical BulkActionBar rollout) ───

export const BulkRiskStatusSchema = z.object({
    riskIds: z.array(z.string().min(1)).min(1).max(100),
    status: z.enum(['OPEN', 'MITIGATING', 'MITIGATED', 'ACCEPTED', 'CLOSED']),
}).strip();

export const BulkRiskAssignSchema = z.object({
    riskIds: z.array(z.string().min(1)).min(1).max(100),
    ownerUserId: z.string().nullable(),
}).strip();

// PR-K — bulk risk import: replaces the CSV importer's N per-row POSTs with
// one request. The usecase dedupes by title and resolves free-text owners to
// members. likelihood/impact are optional (createRisk defaults to 3 and clamps
// to the tenant scale).
export const BulkImportRisksSchema = z.object({
    risks: z.array(z.object({
        title: z.string().min(1),
        description: z.string().optional().nullable(),
        category: z.string().optional().nullable(),
        likelihood: z.coerce.number().int().min(1).max(10).optional(),
        impact: z.coerce.number().int().min(1).max(10).optional(),
        owner: z.string().optional().nullable(),
        ownerUserId: z.string().optional().nullable(),
    }).strip()).min(1).max(RISK_IMPORT_MAX_ROWS),
}).strip().openapi('RiskBulkImportRequest', {
    description: 'Bulk-create risks from a parsed CSV in a single request. Server dedupes by title and resolves owner names/emails to members.',
});

// ─── Control bulk actions (canonical BulkActionBar rollout) ───

export const BulkControlStatusSchema = z.object({
    controlIds: z.array(z.string().min(1)).min(1).max(100),
    // NOT_APPLICABLE is deliberately ABSENT. Marking a control N/A is an
    // applicability DECISION, not a status change: the single-control path
    // (mutations.ts:200-220) requires a justification, stamps
    // applicabilityDecidedByUserId/At, and writes a
    // CONTROL_APPLICABILITY_CHANGED audit row. The bulk path goes through
    // updateMany and can do NONE of that — so accepting it here produced an
    // unjustified, unattributed N/A with an audit row mistyped as
    // status_change. The only guard was client-side, and its own comment
    // named the defect. Set N/A through the applicability action.
    status: z.enum([
        'NOT_STARTED',
        'PLANNED',
        'IN_PROGRESS',
        'IMPLEMENTING',
        'IMPLEMENTED',
        'NEEDS_REVIEW',
    ]),
}).strip();

export const BulkControlAssignSchema = z.object({
    controlIds: z.array(z.string().min(1)).min(1).max(100),
    ownerUserId: z.string().nullable(),
}).strip();

// ─── Vendor bulk actions (canonical BulkActionBar rollout) ───

export const BulkVendorStatusSchema = z.object({
    vendorIds: z.array(z.string().min(1)).min(1).max(100),
    status: z.enum(['ACTIVE', 'ONBOARDING', 'OFFBOARDING', 'OFFBOARDED']),
}).strip();

export const BulkVendorAssignSchema = z.object({
    vendorIds: z.array(z.string().min(1)).min(1).max(100),
    ownerUserId: z.string().nullable(),
}).strip();

// ─── Test plan bulk actions (canonical BulkActionBar rollout) ───

export const BulkTestPlanStatusSchema = z.object({
    planIds: z.array(z.string().min(1)).min(1).max(100),
    status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']),
}).strip();

export const BulkTestPlanAssignSchema = z.object({
    planIds: z.array(z.string().min(1)).min(1).max(100),
    ownerUserId: z.string().nullable(),
}).strip();

// ─── Evidence bulk actions (canonical BulkActionBar rollout — wave B) ───
// Evidence status is workflow-gated (the reviewer-identity review chain),
// so the bulk bar is assign-owner only — no bulk status.

export const BulkEvidenceAssignSchema = z.object({
    evidenceIds: z.array(z.string().min(1)).min(1).max(100),
    ownerUserId: z.string().nullable(),
}).strip();

// ─── Policy bulk actions (canonical BulkActionBar rollout — wave B) ───
// Policy status is approval-gated (can't reach PUBLISHED without APPROVED),
// so the bulk bar is Assign owner + Archive (the one safe terminal verb) —
// no bulk status that could bypass the approval workflow.

export const BulkPolicyAssignSchema = z.object({
    policyIds: z.array(z.string().min(1)).min(1).max(100),
    ownerUserId: z.string().nullable(),
}).strip();

export const BulkPolicyArchiveSchema = z.object({
    policyIds: z.array(z.string().min(1)).min(1).max(100),
}).strip();

// ─── Bulk delete (row-select action bar) ───
// Soft-delete the selected rows (per the shared soft-delete middleware).
export const BulkAssetDeleteSchema = z.object({ assetIds: z.array(z.string().min(1)).min(1).max(100) }).strip();
export const BulkRiskDeleteSchema = z.object({ riskIds: z.array(z.string().min(1)).min(1).max(100) }).strip();
export const BulkControlDeleteSchema = z.object({ controlIds: z.array(z.string().min(1)).min(1).max(100) }).strip();
export const BulkTaskDeleteSchema = z.object({ taskIds: z.array(z.string().min(1)).min(1).max(100) }).strip();
export const BulkTestPlanDeleteSchema = z.object({ planIds: z.array(z.string().min(1)).min(1).max(100) }).strip();
export const BulkTestPlanRestoreSchema = z.object({ planIds: z.array(z.string().min(1)).min(1).max(100) }).strip();
export const BulkEvidenceDeleteSchema = z.object({ evidenceIds: z.array(z.string().min(1)).min(1).max(100) }).strip();
export const BulkEvidenceApproveSchema = z.object({
    evidenceIds: z.array(z.string().min(1)).min(1).max(100),
    // Evidence id → the `reviewMarker` the list showed for it. A row that has
    // changed since is skipped, as is one with no marker here.
    reviewMarkers: z.record(z.string(), z.string().max(128)).optional(),
}).strip();
export const BulkPolicyDeleteSchema = z.object({ policyIds: z.array(z.string().min(1)).min(1).max(100) }).strip();
export const BulkVendorDeleteSchema = z.object({ vendorIds: z.array(z.string().min(1)).min(1).max(100) }).strip();

// ─── Agent-proposal bulk review ───
// One reviewer clearing a batch of the propose-not-commit queue. Same batch
// cap as every register bulk verb above, for the same reason: the transaction
// behind it holds row locks, and an unbounded list is how one click blocks the
// queue for everybody else reviewing it.
export const BulkAgentProposalRejectSchema = z.object({
    proposalIds: z.array(z.string().min(1)).min(1).max(100),
}).strip();

// ─── Issue Compatibility Aliases (deprecated — use Task schemas) ───

/** @deprecated Use CreateTaskSchema */ export const CreateIssueSchema = CreateTaskSchema;
/** @deprecated Use UpdateTaskSchema */ export const UpdateIssueSchema = UpdateTaskSchema;
/** @deprecated Use SetTaskStatusSchema */ export const SetIssueStatusSchema = SetTaskStatusSchema;
/** @deprecated Use AssignTaskSchema */ export const AssignIssueSchema = AssignTaskSchema;
/** @deprecated Use AddTaskLinkSchema */ export const AddIssueLinkSchema = AddTaskLinkSchema;
/** @deprecated Use AddTaskCommentSchema */ export const AddIssueCommentSchema = AddTaskCommentSchema;
/** @deprecated Use BulkTaskAssignSchema */ export const BulkAssignSchema = BulkTaskAssignSchema;
/** @deprecated Use BulkTaskStatusSchema */ export const BulkStatusSchema = BulkTaskStatusSchema;
/** @deprecated Use BulkTaskDueDateSchema */ export const BulkDueDateSchema = BulkTaskDueDateSchema;

// ─── Clauses ───

export const CLAUSE_PROGRESS_STATUSES = ['NOT_STARTED', 'IN_PROGRESS', 'READY', 'NEEDS_REVIEW'] as const;

export const UpdateClauseProgressSchema = z.object({
    // The ClauseStatus enum (#4738): a value outside it used to reach Prisma
    // and fail as a 500 rather than a 400.
    status: z.enum(CLAUSE_PROGRESS_STATUSES),
    // Absent leaves the stored notes as they are; null or '' clears them.
    notes: z.string().max(5000).optional().nullable(),
}).strip();

// ─── Auth ───

export const AuthRegisterSchema = z.object({
    email: z.string().email(),
    // The length policy (8 to 128) is the route's, so a refusal carries its
    // code (#4686); a schema floor here answered a bare VALIDATION_ERROR.
    password: z.string().min(1),
    name: z.string().min(1),
    // Omitted: an account only, for the workspace or organization invitation
    // in the request's cookie (#4689). Present: a new workspace.
    orgName: z.string().optional(),
}).strip().openapi('AuthRegisterRequest', {
    description: 'Self-service signup payload. With `orgName`, creates a workspace and makes the new account its Owner. Without it, creates an account only, and only for the pending invitation in the request\'s invite cookie, sent to the same email. The password must be 8 to 128 characters and is checked against HIBP via k-anonymity before persistence; emailVerification is initiated server-side.',
});

// `action: 'login'` was removed 2026-04-22 — the old bespoke /api/auth/
// register login endpoint was a parallel path to NextAuth's Credentials
// provider. All production login now flows through NextAuth. The legacy
// union is kept as a single-variant union for Zod-discriminated-union
// compatibility; the variant check still catches other malformed bodies.
export const AuthActionSchema = z.discriminatedUnion('action', [
    AuthRegisterSchema.extend({ action: z.literal('register') }),
]);

// ─── Evidence Bundles ───

export const CreateBundleSchema = z.object({
    name: z.string().min(1).max(200),
}).strip();

export const AddBundleItemSchema = z.object({
    entityType: z.enum(['FILE', 'EVIDENCE', 'INTEGRATION']),
    entityId: z.string().min(1),
    label: z.string().max(500).optional(),
}).strip();

// ─── Vendor Management ───

export const CreateVendorSchema = z.object({
    name: z.string().min(1).max(200),
    legalName: z.string().max(300).optional().nullable(),
    websiteUrl: httpUrl().max(500).optional().nullable(),
    domain: z.string().max(200).optional().nullable(),
    country: z.string().max(100).optional().nullable(),
    description: z.string().max(5000).optional().nullable(),
    ownerUserId: z.string().optional().nullable(),
    status: z.enum(['ACTIVE', 'ONBOARDING', 'OFFBOARDING', 'OFFBOARDED']).optional(),
    criticality: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
    inherentRisk: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional().nullable(),
    dataAccess: z.enum(['NONE', 'LOW', 'MEDIUM', 'HIGH']).optional().nullable(),
    isSubprocessor: z.boolean().optional(),
    tags: z.array(z.string().max(50)).max(20).optional().nullable(),
    nextReviewAt: z.string().optional().nullable(),
    contractRenewalAt: z.string().optional().nullable(),
}).strip().openapi('VendorCreateRequest', {
    description: 'Create a vendor (third-party supplier) record. Risk + criticality fields drive vendor-tiering and audit-cycle scope. description is encrypted at rest.',
});

export const UpdateVendorSchema = z.object({
    name: z.string().min(1).max(200).optional(),
    legalName: z.string().max(300).optional().nullable(),
    websiteUrl: httpUrl().max(500).optional().nullable(),
    domain: z.string().max(200).optional().nullable(),
    country: z.string().max(100).optional().nullable(),
    description: z.string().max(5000).optional().nullable(),
    ownerUserId: z.string().optional().nullable(),
    status: z.enum(['ACTIVE', 'ONBOARDING', 'OFFBOARDING', 'OFFBOARDED']).optional(),
    criticality: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
    inherentRisk: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional().nullable(),
    residualRisk: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional().nullable(),
    dataAccess: z.enum(['NONE', 'LOW', 'MEDIUM', 'HIGH']).optional().nullable(),
    isSubprocessor: z.boolean().optional(),
    tags: z.array(z.string().max(50)).max(20).optional().nullable(),
    nextReviewAt: z.string().optional().nullable(),
    contractRenewalAt: z.string().optional().nullable(),
}).strip().openapi('VendorUpdateRequest', {
    description: 'Partial update for a vendor. residualRisk is computed from inherentRisk + control coverage; allow direct override here for SoC analyst workflow.',
});

export const CreateVendorDocumentSchema = z.object({
    // The types a person may record now (#6017). Since deploy 2 this is every
    // type; SERVICE_ORGANISATION_REPORT_TYPES_RECORDABLE is the brake that would
    // take the service-organisation report types out again.
    type: z.enum(RECORDABLE_VENDOR_DOCUMENT_TYPES),
    fileId: z.string().optional().nullable(),
    externalUrl: httpUrl().max(1000).optional().nullable(),
    title: z.string().max(300).optional().nullable(),
    validFrom: z.string().optional().nullable(),
    validTo: z.string().optional().nullable(),
    notes: z.string().max(5000).optional().nullable(),
    // B8 — free-text folder label (e.g. "Contracts/2026"). Sanitised
    // + trimmed at the usecase boundary; null/empty maps to "no folder".
    folder: z.string().max(120).optional().nullable(),
}).strip();

// #6017 — a client-side control (complementary user entity control) a vendor's
// report says the client must operate. Numbers and paraphrase only: the
// report's own number, and a short paraphrase, never pasted report text.
export const VENDOR_CLIENT_CONTROL_REFERENCE_MAX = 40;
export const VENDOR_CLIENT_CONTROL_DESCRIPTION_MAX = 1000;

export const CreateVendorClientControlSchema = z.object({
    reference: z.string().max(VENDOR_CLIENT_CONTROL_REFERENCE_MAX).optional().nullable(),
    description: z.string().trim().min(1).max(VENDOR_CLIENT_CONTROL_DESCRIPTION_MAX),
    documentId: z.string().min(1).max(100).optional().nullable(),
    controlId: z.string().min(1).max(100).optional().nullable(),
}).strict();

export const UpdateVendorClientControlSchema = z.object({
    reference: z.string().max(VENDOR_CLIENT_CONTROL_REFERENCE_MAX).optional().nullable(),
    description: z.string().trim().min(1).max(VENDOR_CLIENT_CONTROL_DESCRIPTION_MAX).optional(),
    documentId: z.string().min(1).max(100).optional().nullable(),
    controlId: z.string().min(1).max(100).optional().nullable(),
}).strict();

export const StartAssessmentSchema = z.object({
    templateKey: z.string().min(1).max(100),
}).strip();

// Epic G-3 — outbound send of a published VendorAssessmentTemplate to
// an external respondent. `templateVersionId` pins the concrete
// published template version; the usecase enforces PUBLISHED state and
// in-flight idempotency (see vendor-assessment-send.ts).
export const SendVendorAssessmentSchema = z.object({
    templateVersionId: z.string().min(1).max(100),
    respondentEmail: z.string().email(),
    respondentName: z.string().max(200).optional(),
    expiresInDays: z.number().int().min(1).max(90).optional(),
    force: z.boolean().optional(),
}).strip();

export const SaveAssessmentAnswersSchema = z.object({
    answers: z.array(z.object({
        questionId: z.string().min(1),
        answerJson: z.any(),
    })).min(1).max(200),
}).strip();

export const DecideAssessmentSchema = z.object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    notes: z.string().max(5000).optional().nullable(),
}).strip();

export const SetVendorReviewSchema = z.object({
    nextReviewAt: z.string().optional().nullable(),
    contractRenewalAt: z.string().optional().nullable(),
}).strip();

export const AddVendorLinkSchema = z.object({
    entityType: z.enum(['ASSET', 'RISK', 'ISSUE', 'CONTROL']),
    entityId: z.string().min(1),
    relation: z.enum(['USES', 'STORES_DATA_FOR', 'PROVIDES_SERVICE_TO', 'MITIGATES', 'RELATED']).optional(),
}).strip();

// ─── Control Test Schemas ───

// R3-P2 / PR-CC — `method` is NOT accepted on either write path. It is a
// derived projection of `automationType` (`deriveMethodFromAutomationType`),
// so a plan becomes AUTOMATED by acquiring an automationType + schedule via
// the schedule endpoint — never by a caller asserting `method: 'AUTOMATED'`.
// Accepting it here let the two columns drift (badge said AUTOMATED while
// automationType stayed MANUAL and nothing was scheduled).
export const CreateTestPlanSchema = z.object({
    name: z.string().min(1).max(500),
    description: z.string().max(10000).nullable().optional(),
    frequency: z.enum(['AD_HOC', 'DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUALLY']).optional().default('AD_HOC'),
    ownerUserId: z.string().nullable().optional(),
    expectedEvidence: z.any().nullable().optional(),
    steps: z.array(z.object({
        instruction: z.string().min(1).max(10000),
        expectedOutput: z.string().max(10000).nullable().optional(),
    })).optional(),
}).strip();

export const UpdateTestPlanSchema = z.object({
    name: z.string().min(1).max(500).optional(),
    description: z.string().max(10000).nullable().optional(),
    frequency: z.enum(['AD_HOC', 'DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUALLY']).optional(),
    ownerUserId: z.string().nullable().optional(),
    expectedEvidence: z.any().nullable().optional(),
    // ARCHIVED accepted so single-plan archive works from the detail page —
    // the bulk path (`bulkSetTestPlanStatus`) already allowed it, so omitting
    // it here made the detail form's own ARCHIVED option 400.
    status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']).optional(),
    // R3-P2 — steps are now editable after creation. When present, the
    // array REPLACES the plan's existing procedure (empty array clears it).
    steps: z.array(z.object({
        instruction: z.string().min(1).max(10000),
        expectedOutput: z.string().max(10000).nullable().optional(),
    })).optional(),
}).strip();

export const CompleteTestRunSchema = z.object({
    result: z.enum(['PASS', 'FAIL', 'INCONCLUSIVE']),
    notes: z.string().max(10000).nullable().optional(),
    findingSummary: z.string().max(2000).nullable().optional(),
}).strip();

export const LinkTestEvidenceSchema = z.object({
    kind: z.enum(['FILE', 'EVIDENCE', 'LINK', 'INTEGRATION_RESULT']),
    fileId: z.string().nullable().optional(),
    evidenceId: z.string().nullable().optional(),
    url: httpUrl().nullable().optional(),
    integrationResultId: z.string().nullable().optional(),
    note: z.string().max(2000).nullable().optional(),
}).strip();

// Epic G-2 — schedule a ControlTestPlan. The cross-field invariants
// (SCRIPT/INTEGRATION must have a schedule; MANUAL must not) are
// enforced at the usecase boundary so the validation error message
// can reference the plan rather than the raw zod path. Zod just
// shape-checks here.
export const ScheduleTestPlanSchema = z.object({
    schedule: z.string().min(1).max(120).nullable(),
    scheduleTimezone: z.string().min(1).max(64).nullable().optional(),
    automationType: z.enum(['MANUAL', 'SCRIPT', 'INTEGRATION']),
    // automationConfig is shaped per handler. We accept any
    // JSON-serialisable blob here — the SCRIPT and INTEGRATION
    // handlers (next G-2 prompt) carry their own per-handler shape
    // checks.
    automationConfig: z.unknown().nullable().optional(),
}).strip();

// ─── Epic G-3 — Vendor Assessment Template Authoring ──────────────
//
// Per-answerType cross-field validation (e.g. SCALE requires
// scaleConfigJson, SINGLE_SELECT requires optionsJson) is enforced
// at the usecase boundary so the error message can name the
// answer type rather than report a generic "missing field".

export const CreateVendorAssessmentTemplateSchema = z.object({
    /// Stable template identifier shared across versions. The usecase
    /// canonicalizes input to lowercase-kebab-case before persisting.
    key: z.string().min(1).max(120),
    name: z.string().min(1).max(500),
    description: z.string().max(10000).nullable().optional(),
    /// Tenant copies default to false. Global templates surface in
    /// the catalog browse UI for cloning into a tenant.
    isGlobal: z.boolean().optional().default(false),
}).strip();

export const AddVendorAssessmentTemplateSectionSchema = z.object({
    title: z.string().min(1).max(500),
    description: z.string().max(10000).nullable().optional(),
    /// Per-section weight applied during scoring. Null = equal weight.
    weight: z.number().nonnegative().optional().nullable(),
    /// Optional explicit position. When omitted the usecase auto-
    /// assigns max(siblings)+1.
    sortOrder: z.number().int().nonnegative().optional(),
}).strip();

export const AddVendorAssessmentTemplateQuestionSchema = z.object({
    prompt: z.string().min(1).max(5000),
    answerType: z.enum([
        'YES_NO',
        'SINGLE_SELECT',
        'MULTI_SELECT',
        'TEXT',
        'NUMBER',
        'SCALE',
        'FILE_UPLOAD',
    ]),
    required: z.boolean().optional().default(true),
    weight: z.number().nonnegative().optional().default(1),
    /// SINGLE_SELECT / MULTI_SELECT — required for those types
    /// (enforced at the usecase boundary).
    optionsJson: z
        .array(
            z.object({
                label: z.string().min(1).max(500),
                value: z.string().min(1).max(500),
                points: z.number().optional(),
            }),
        )
        .nullable()
        .optional(),
    /// SCALE — required for that type. min must be < max.
    scaleConfigJson: z
        .object({
            min: z.number().int(),
            max: z.number().int(),
            labels: z.array(z.string().max(120)).max(10).optional(),
        })
        .nullable()
        .optional(),
    /// Legacy compatibility with the existing scoring service.
    riskPointsJson: z.unknown().nullable().optional(),
    sortOrder: z.number().int().nonnegative().optional(),
}).strip();

/// #4934 — edit a section of a DRAFT template. Every field is optional;
/// an absent field keeps its stored value. The usecase refuses a published
/// template, as it does for every other edit.
export const UpdateVendorAssessmentTemplateSectionSchema = z.object({
    title: z.string().min(1).max(500).optional(),
    description: z.string().max(10000).nullable().optional(),
    weight: z.number().nonnegative().nullable().optional(),
}).strip();

/// #4934 — edit a question of a DRAFT template. The same fields as the add
/// schema, every one optional and none defaulted, so an absent field keeps
/// its stored value. The per-answerType check runs over the MERGED question
/// at the usecase, so changing the type to a choice question without
/// options is refused there, by name.
export const UpdateVendorAssessmentTemplateQuestionSchema = z.object({
    prompt: z.string().min(1).max(5000).optional(),
    answerType: z
        .enum([
            'YES_NO',
            'SINGLE_SELECT',
            'MULTI_SELECT',
            'TEXT',
            'NUMBER',
            'SCALE',
            'FILE_UPLOAD',
        ])
        .optional(),
    required: z.boolean().optional(),
    weight: z.number().nonnegative().optional(),
    optionsJson: z
        .array(
            z.object({
                label: z.string().min(1).max(500),
                value: z.string().min(1).max(500),
                points: z.number().optional(),
            }),
        )
        .max(50)
        .nullable()
        .optional(),
    scaleConfigJson: z
        .object({
            min: z.number().int(),
            max: z.number().int(),
            labels: z.array(z.string().max(120)).max(10).optional(),
        })
        .nullable()
        .optional(),
}).strip();

export const ReorderVendorAssessmentTemplateSchema = z.object({
    sections: z.array(
        z.object({
            id: z.string().min(1).max(120),
            sortOrder: z.number().int().nonnegative(),
            questions: z.array(
                z.object({
                    id: z.string().min(1).max(120),
                    sectionId: z.string().min(1).max(120),
                    sortOrder: z.number().int().nonnegative(),
                }),
            ).optional(),
        }),
    ).max(200),
}).strip();

export const ReviewVendorAssessmentSchema = z.object({
    /// Per-answer overrides. The reviewer can adjust a subset; any
    /// answer not in this list keeps its auto-computed points.
    overrides: z
        .array(
            z.object({
                questionId: z.string().min(1).max(120),
                /// Override numeric points. Null clears a previous
                /// override; undefined leaves it untouched. Float
                /// because some weighted modes produce fractional
                /// effective points.
                overridePoints: z.number().nullable().optional(),
                /// Free-text reviewer commentary; max 5000 chars.
                reviewerNotes: z.string().max(5000).nullable().optional(),
            }),
        )
        .max(500)
        .optional()
        .default([]),
    /// Manual final-rating override. Null = let the engine derive
    /// from score + ratingThresholds. Undefined = no opinion (engine
    /// derivation also wins).
    finalRiskRating: z
        .enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
        .nullable()
        .optional(),
    /// Assessment-level reviewer note, distinct from per-answer notes.
    reviewerNotes: z.string().max(10000).nullable().optional(),
}).strip();

export const CloneVendorAssessmentTemplateSchema = z.object({
    /// SAME_KEY_NEW_VERSION — produce a new draft revision of the
    /// existing template family. The previous latest version
    /// retains its data (live assessments stay pinned via
    /// templateVersionId) but loses the isLatestVersion flag.
    ///
    /// NEW_KEY — fork into a separate template family. Caller
    /// must supply a new `key`.
    mode: z.enum(['SAME_KEY_NEW_VERSION', 'NEW_KEY']),
    key: z.string().min(1).max(120).optional(),
    name: z.string().min(1).max(500).optional(),
    description: z.string().max(10000).nullable().optional(),
}).strip();
