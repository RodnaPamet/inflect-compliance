/**
 * The PM module's item text on the server (Islestone module A2; Islestone's
 * `src/app-layer/usecases/item-text.ts`, same licensor; its owner decisions
 * 340 and 368 to 374).
 *
 * A work item's description and a comment's body are one format: an
 * item-text document (`src/lib/pm/item-text.ts`), stored encrypted as JSON
 * (`descriptionJson`, `bodyJson`) beside its plain-text projection
 * (`description`, `body`), written together.
 *
 * Two doors:
 *
 *   - `itemTextFromInput`: what a request brings. A document is validated and
 *     sanitised (`sanitizeItemTextDocument`, 400 `RICH_TEXT_INVALID` naming the
 *     path); a plain string is converted by its lines, its `<@userId>` tokens
 *     mentioning people only for a person's own write (the caller's
 *     `mentions`). It names an agent only where the caller says so (`agents`,
 *     6.3d): the comment that asks one, and no other text. The projection is
 *     always computed here, never taken from the caller. A text with nothing a
 *     reader would see is `null`.
 *   - `itemTextFromStored`: a stored row as a document: its JSON while it
 *     projects the stored text, else the text converted (the module starts
 *     fresh, decision 800, so a stale pair is a defect, never a roll).
 */
import { ValidationError } from '@/lib/errors/types';
import { EVERY_TOKEN, NO_MENTIONS, normaliseItemPlainText, plainTextToItemText, type MentionAllowance } from '@/lib/pm/convert-plain-text';
import { itemTextHasContent, itemTextPlainText, type ItemTextDocument } from '@/lib/pm/item-text';
import { DEFAULT_ITEM_TEXT_LIMITS, NO_AGENTS, sanitizeItemTextDocument, type AgentAllowance } from '@/lib/pm/item-text-sanitize';
import { agentIdsOf, mentionIdsOf } from '@/lib/pm/mention-token';

export { EVERY_TOKEN, NO_AGENTS, NO_MENTIONS, type AgentAllowance, type MentionAllowance };

/** What a request may send as item text: a document, a plain string, or nothing. */
export type ItemTextInput = string | ItemTextDocument | Readonly<Record<string, unknown>> | null | undefined;

/** Item text ready to store: the document, its JSON and its projection, and the people and the agents its nodes name. */
export interface ItemText {
    document: ItemTextDocument;
    json: string;
    plainText: string;
    mentionIds: string[];
    agentIds: string[];
}

export type ItemTextField = 'description' | 'comment';

function ready(document: ItemTextDocument): ItemText {
    return { document, json: JSON.stringify(document), plainText: itemTextPlainText(document), mentionIds: mentionIdsOf(document), agentIds: agentIdsOf(document) };
}

/** A request's item text, validated and ready to store; `null` when it holds nothing a reader would see. */
export function itemTextFromInput(raw: ItemTextInput | unknown, opts: { field: ItemTextField; mentions?: MentionAllowance; agents?: AgentAllowance }): ItemText | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw === 'string') {
        const doc = plainTextToItemText(raw, opts.mentions ?? NO_MENTIONS, opts.agents);
        return doc ? ready(doc) : null;
    }
    const result = sanitizeItemTextDocument(raw, DEFAULT_ITEM_TEXT_LIMITS, opts.agents);
    if (!result.ok) {
        const noun = opts.field === 'comment' ? "The comment's text" : 'The description';
        throw new ValidationError(`${noun} is not valid at ${result.refusal.path}: ${result.refusal.problem}`, {
            reason: 'RICH_TEXT_INVALID',
            path: result.refusal.path,
            problem: result.refusal.problem,
        });
    }
    return itemTextHasContent(result.document) ? ready(result.document) : null;
}

function parseStoredDocument(json: string): ItemTextDocument | null {
    try {
        const parsed: unknown = JSON.parse(json);
        if (parsed && typeof parsed === 'object' && (parsed as { type?: unknown }).type === 'doc' && Array.isArray((parsed as { content?: unknown }).content)) {
            return parsed as ItemTextDocument;
        }
    } catch {
        // Unreadable: read from the text.
    }
    return null;
}

function projectsTo(doc: ItemTextDocument, text: string): boolean {
    const projection = itemTextPlainText(doc);
    return projection === text || normaliseItemPlainText(projection) === normaliseItemPlainText(text);
}

/** A stored row's document, or `null` for a row with no text; `recorded` names who its tokens may mention. */
export function itemTextFromStored(text: string | null | undefined, json: string | null | undefined, recorded: Iterable<string> = []): ItemTextDocument | null {
    if (!text) return null;
    if (json) {
        const doc = parseStoredDocument(json);
        if (doc && projectsTo(doc, text)) return doc;
    }
    const allowed = new Set(recorded);
    return plainTextToItemText(text, (id) => allowed.has(id));
}

/** A person's own plain string names people by its tokens; anyone else's names nobody. */
export function tokenAllowance(personWrite: boolean): MentionAllowance {
    return personWrite ? EVERY_TOKEN : NO_MENTIONS;
}
