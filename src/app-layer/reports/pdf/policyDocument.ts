/**
 * Policy Document PDF Generator (B9).
 *
 * Produces a publication-quality export of a single policy:
 *
 *   • A branded cover page with a "logo" wordmark, the policy
 *     title, category, classification chip, and the provenance
 *     row (version + effective date + next review + owner).
 *   • A clickable Table of Contents — each row links to the
 *     matching section via PDFKit's `addNamedDestination` + `link.goTo`.
 *   • Body sections rendered with explicit page breaks so a long
 *     Purpose section never bleeds into Scope mid-paragraph.
 *   • The shared `applyHeadersAndFooters` stamping pass for the
 *     per-page chrome (tenant name, title, date, page counter,
 *     classification suffix).
 *
 * The policy's content (Markdown-ish text stored in
 * `PolicyVersion.contentText`) is parsed into sections by `#` /
 * `##` heading markers. Sections without an explicit `# Heading`
 * are folded into a single "Policy" section so a freshly-created
 * policy still exports cleanly.
 */
import { reportText, reportWording, type ReportWording } from '@/lib/pdf/wording';
import type { Locale } from '@/lib/locale-constants';
import crypto from 'crypto';
import { parseDocument } from 'htmlparser2';
import { textContent } from 'domutils';
import type { ChildNode, Element, Text } from 'domhandler';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { assertCanReadPolicies } from '@/app-layer/policies/policy.policies';
import { logEvent } from '@/app-layer/events/audit';
import { notFound } from '@/lib/errors/types';
import { PolicyRepository } from '@/app-layer/repositories/PolicyRepository';
import { createPdfDocument } from '@/lib/pdf/pdfKitFactory';
import { applyHeadersAndFooters } from '@/lib/pdf/layout';
import {
    addPolicyCoverPage,
    addPolicyToc,
    addPolicySectionTitle,
    addPolicyBodyParagraph,
    classificationLabel,
    type PolicyClassification,
    type PolicyPdfMeta,
    type PolicyTocEntry,
} from '@/lib/pdf/policyLayout';
import type { ReportMeta } from '@/lib/pdf/types';
import prisma from '@/lib/prisma';

interface PolicyPdfOptions {
    /**
     * The handling classification — drives the cover chip + per-page
     * footer suffix. Default `INTERNAL` (the safest default for an
     * organisation-internal policy document).
     */
    classification?: PolicyClassification;
    /** The exporter's language (#5996). Absent reads as English. */
    locale?: Locale;
}

/**
 * The titles the section parsers give a part that names none. They stay the
 * parsers' English (their tests pin it); the export words them in its own
 * language. Any other heading is printed as written (a heading that reads
 * exactly "Policy" or "Section" is worded too, which says the same thing).
 */
const UNNAMED_SECTION_TITLE = { Policy: 'policy.defaultSection', Section: 'policy.untitledSection' } as const;

function sectionTitle(w: ReportWording, title: string): string {
    const key = UNNAMED_SECTION_TITLE[title as keyof typeof UNNAMED_SECTION_TITLE];
    return key ? w.t(key) : title;
}

interface ParsedSection {
    title: string;
    body: string;
}

/**
 * Parse the policy's Markdown-ish body into ordered sections. A
 * line starting with `# ` opens a new top-level section. Lines
 * starting with `## ` are folded into the current section as
 * subsection prose (they aren't section breaks — that would push
 * the TOC too deep for a one-page policy export).
 *
 * If the body has no top-level heading at all, returns a single
 * "Policy" section carrying the whole body.
 */
function parseSections(content: string): ParsedSection[] {
    const lines = content.split(/\r?\n/);
    const sections: ParsedSection[] = [];
    let current: ParsedSection | null = null;

    for (const raw of lines) {
        const m = /^#\s+(.+)$/.exec(raw);
        if (m) {
            if (current) sections.push(current);
            current = { title: m[1].trim(), body: '' };
            continue;
        }
        if (current) {
            current.body += (current.body ? '\n' : '') + raw;
        } else {
            // Pre-heading prose — open an implicit section.
            current = { title: 'Policy', body: raw };
        }
    }
    if (current) sections.push(current);

    // Trim trailing blank lines per-section.
    for (const s of sections) {
        s.body = s.body.replace(/\n+$/g, '').trim();
    }

    if (sections.length === 0) {
        return [{ title: 'Policy', body: '' }];
    }
    return sections;
}

/**
 * Parse an HTML policy body (contentType === 'HTML') into the same ordered
 * `ParsedSection[]` the markdown path produces, so the cover + clickable TOC
 * + per-section page breaks all work unchanged. Headings (`<h1>`–`<h3>`) open
 * sections; `<h4>`–`<h6>` and block elements (`<p>`, lists, `<blockquote>`,
 * `<table>`) become body paragraphs; loose text and inline or unrecognised
 * elements between blocks become a paragraph of their own, so no text of the
 * stored policy is left out of the export; `<hr>` page breaks are implicit
 * section boundaries (each section already starts a fresh page). Uses a real
 * HTML parser (htmlparser2 + domutils) — no regex HTML handling.
 */
/** Layout wrappers whose children are walked as if they stood at the top level. */
const UNWRAPPED_TAGS: ReadonlySet<string> = new Set([
    'div', 'section', 'article', 'main', 'header', 'footer', 'body', 'html',
]);
/** Elements whose text is not policy prose: never appended to a section. */
const NO_TEXT_TAGS: ReadonlySet<string> = new Set([
    'head', 'title', 'style', 'script', 'meta', 'link', 'br', 'img',
]);

export function htmlToSections(html: string): ParsedSection[] {
    const doc = parseDocument(html);
    const sections: ParsedSection[] = [];
    let current: ParsedSection | null = null;

    const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
    const appendParagraph = (text: string) => {
        const t = text.trim();
        if (!t) return;
        if (!current) current = { title: 'Policy', body: '' };
        current.body += (current.body ? '\n\n' : '') + t;
    };

    // Text that sits directly between blocks — a bare text node, or an inline
    // or unrecognised element (`<span>`, `<strong>`, `<section>`'s loose
    // text) — gathered into ONE paragraph and flushed at the next block, so
    // `text <b>bold</b> more` stays one line rather than three.
    let inline = '';
    const flushInline = () => {
        appendParagraph(clean(inline));
        inline = '';
    };

    // The nodes still to read, next one last; `null` marks the end of an
    // unwrapped wrapper. A list rather than recursion: a policy may nest its
    // wrappers deeper than the call stack goes.
    const pending: (ChildNode | null)[] = [];
    const readNext = (nodes: readonly ChildNode[]) => {
        for (let k = nodes.length - 1; k >= 0; k--) pending.push(nodes[k]);
    };
    readNext(doc.children as ChildNode[]);
    while (pending.length > 0) {
        const node = pending.pop();
        if (!node) {
            flushInline();
            continue;
        }
        if (node.type === 'text') {
            // Top-level prose used to be SKIPPED (#5305), so it was missing
            // from the PDF with no sign that anything was left out.
            inline += (node as Text).data;
            continue;
        }
        if (node.type !== 'tag') continue;
        const el = node as Element;
        const tag = el.name.toLowerCase();
        if (/^h[1-3]$/.test(tag)) {
            flushInline();
            if (current) sections.push(current);
            current = { title: clean(textContent(el)) || 'Section', body: '' };
        } else if (/^h[4-6]$/.test(tag)) {
            // A sub-clause heading (a Word "Heading 4" pulled from
            // SharePoint) stays in its section as its own paragraph. It
            // used to be dropped, so the exported policy silently differed
            // from the stored one (#5305).
            flushInline();
            appendParagraph(clean(textContent(el)));
        } else if (tag === 'ul' || tag === 'ol') {
            flushInline();
            const items = el.children
                .filter((c): c is Element => c.type === 'tag' && c.name.toLowerCase() === 'li')
                .map((li) => `• ${clean(textContent(li))}`)
                .filter((s) => s.length > 2);
            if (items.length) appendParagraph(items.join('\n'));
        } else if (UNWRAPPED_TAGS.has(tag)) {
            flushInline();
            pending.push(null); // unwrap layout wrappers
            readNext(el.children);
        } else if (tag === 'p' || tag === 'blockquote' || tag === 'table' || tag === 'pre') {
            flushInline();
            appendParagraph(clean(textContent(el)));
        } else if (tag === 'hr') {
            flushInline();
        } else if (!NO_TEXT_TAGS.has(tag)) {
            // Inline or unrecognised: its text joins the running paragraph.
            inline += textContent(el);
        }
    }

    flushInline();
    if (current) sections.push(current);
    if (sections.length === 0) return [{ title: 'Policy', body: '' }];
    return sections;
}

/** Heuristic: does this body look like HTML (vs markdown/plain text)? */
export function looksLikeHtml(content: string): boolean {
    return /<\/?(h[1-6]|p|hr|ul|ol|li|div|table|blockquote)\b/i.test(content);
}

/**
 * The per-page watermark for a policy export (#5133). A policy that has not
 * been published (draft, in review, approved but not yet in force) is
 * stamped DRAFT, so it cannot be mistaken for the live policy. A published
 * policy, and an archived one (a record of what was in force), carries none.
 */
export function policyWatermark(status: string): 'DRAFT' | 'NONE' {
    return status === 'PUBLISHED' || status === 'ARCHIVED' ? 'NONE' : 'DRAFT';
}

export async function generatePolicyDocumentPdf(
    ctx: RequestContext,
    policyId: string,
    options?: PolicyPdfOptions,
): Promise<PDFKit.PDFDocument> {
    // The policy reads' own gate: the coarse read tier AND the granular
    // `policies.view` key, which a custom role or an API key's scopes can
    // withhold while the coarse tier still reads true.
    assertCanReadPolicies(ctx);

    const policy = await runInTenantContext(ctx, async (db) => {
        const p = await PolicyRepository.getById(db, ctx, policyId);
        if (!p) throw notFound('Policy not found');
        return p;
    });

    const tenant = await prisma.tenant.findUnique({
        where: { id: ctx.tenantId },
        select: { name: true },
    });

    const classification: PolicyClassification =
        options?.classification ?? 'INTERNAL';

    const currentVersion = policy.currentVersion;
    const versionNumber = currentVersion?.versionNumber ?? policy.lifecycleVersion ?? 1;
    const content = currentVersion?.contentText ?? '';
    // HTML policies (page-break <hr> + heading sections) parse via the DOM so
    // tags never bleed into the PDF; markdown keeps the `#`-heading parser.
    const isHtml = currentVersion?.contentType === 'HTML' || looksLikeHtml(content);
    const sections = isHtml ? htmlToSections(content) : parseSections(content);

    // The exporter's language (#5996, owner decision 2026-11-28). A title or
    // category installed from a template reads in it, as on the page; the
    // policy's text is printed as the workspace adopted it.
    const w = await reportWording(options?.locale);
    const { t } = w;
    const policyTitle = reportText(w, policy.title);
    const policyMeta: PolicyPdfMeta = {
        wording: w,
        tenantName: tenant?.name || t('layout.tenantFallback'),
        policyTitle,
        category: reportText(w, policy.category),
        versionNumber,
        effectiveAt:
            currentVersion?.createdAt instanceof Date
                ? currentVersion.createdAt.toISOString()
                : null,
        nextReviewAt:
            policy.nextReviewAt instanceof Date
                ? policy.nextReviewAt.toISOString()
                : null,
        ownerName: policy.owner?.name ?? null,
        classification,
        generatedAt: new Date().toISOString(),
    };

    // `ReportMeta` (shared chrome) carries a smaller surface — feed
    // the same fields so the per-page header/footer aligns with the
    // cover page. The watermark says whether this text is in force: it is
    // DRAFT for a policy not yet published, whatever its classification.
    // The classification is on the cover and in the footer, not here
    // (#5133). The watermark slot used to carry it, so every CONFIDENTIAL
    // or RESTRICTED export was stamped DRAFT and a real draft was not.
    const dataHash = crypto
        .createHash('sha256')
        .update(
            JSON.stringify({
                policyId: policy.id,
                version: versionNumber,
                contentLen: content.length,
            }),
        )
        .digest('hex');

    const meta: ReportMeta = {
        wording: w,
        tenantName: policyMeta.tenantName,
        reportTitle: policyTitle,
        reportSubtitle: policyMeta.category || undefined,
        generatedAt: policyMeta.generatedAt,
        watermark: policyWatermark(policy.status),
        contentHash: dataHash,
    };

    const doc = createPdfDocument(meta);

    // ─── Cover ───
    addPolicyCoverPage(doc, policyMeta);

    // ─── TOC ───
    const toc: PolicyTocEntry[] = sections.map((s, i) => ({
        title: sectionTitle(w, s.title),
        destName: `policy-section-${i}`,
    }));
    addPolicyToc(doc, toc, t('policy.toc'));

    // ─── Body sections ───
    for (let i = 0; i < sections.length; i++) {
        const section = sections[i];
        // First section: we're already on a fresh page from the TOC
        // pagebreak. Subsequent sections force their own page so
        // the section boundary reads as a section boundary, not a
        // continuation.
        if (i > 0) doc.addPage();

        addPolicySectionTitle(doc, toc[i].title, toc[i].destName);

        // Paragraphs split on blank lines.
        const paragraphs = section.body
            .split(/\n\s*\n/)
            .map((p) => p.trim())
            .filter(Boolean);
        if (paragraphs.length === 0) {
            addPolicyBodyParagraph(doc, t('policy.noContent'));
        } else {
            for (const para of paragraphs) {
                // Replace `##` sub-headings with bold-looking prose
                // (the TOC keeps a single layer; sub-headings stay
                // visible in the body).
                const cleaned = para
                    .replace(/^##\s+/, '')
                    .replace(/^-\s+/gm, '• ');
                addPolicyBodyParagraph(doc, cleaned);
            }
        }
    }

    // Per-page chrome — header + footer + (optional) watermark
    // stamped on every buffered page except the cover.
    applyHeadersAndFooters(doc, {
        ...meta,
        // Encode the classification into the page footer suffix
        // by overriding the title slot — this keeps the existing
        // header layout (left=tenant, center=title, right=date)
        // without needing a new stamping pass.
        reportTitle: `${policyTitle} · ${classificationLabel(w, classification).toLocaleUpperCase(w.locale)}`,
    });

    // Audit-log the export at the usecase layer. The route stays
    // thin (per the `policy-routes-guardrail` structural rule
    // forbidding direct `logEvent` calls in policy routes). The
    // logging fires AFTER the PDF is built so a generator failure
    // doesn't write a misleading "exported" entry.
    await runInTenantContext(ctx, async (db) => {
        await logEvent(db, ctx, {
            action: 'POLICY_EXPORTED',
            entityType: 'Policy',
            entityId: policyId,
            details: JSON.stringify({ classification, format: 'pdf' }),
            // The audit schema's own shape for an export (`data_lifecycle`,
            // as the NIS2 export writes it). It was `category: 'document'`,
            // which the schema has no member for, so `logEvent` refused the
            // row with a 400 AFTER the PDF was built: no policy export ever
            // reached its caller, and none was ever recorded.
            detailsJson: {
                category: 'data_lifecycle',
                operation: 'exported',
                model: 'Policy',
                recordCount: 1,
            },
            metadata: { format: 'pdf', classification },
        });
    });

    return doc;
}
