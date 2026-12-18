# 2026-12-18 — The PM module's item-text set and sanitiser (F2b)

## Design

The module's descriptions and comments are item-text documents (Islestone's
decision 340): ProseMirror JSON over a closed node set. F2b brings that set
before any table stores one, so A1 and A2 write through it from their first
row.

- `src/lib/pm/item-text.ts` states the set as a table without Tiptap, for
  the server and the renderer.
- `src/lib/pm/item-text-schema.ts` states it as Tiptap extensions, for the
  editor; the test builds Tiptap's schema from them and holds the table equal.
- `src/lib/pm/item-text-sanitize.ts` is the one server door: a request's
  document is refused by path, or returned canonical with its projection and
  the people it mentions.

## Files

| File | Role |
|---|---|
| `src/lib/pm/item-text.ts` | The node and mark table, `itemTextPlainText`, `itemTextHasContent` |
| `src/lib/pm/item-text-schema.ts` | `itemTextSchemaExtensions()`, `PersonMention` |
| `src/lib/pm/item-text-sanitize.ts` | `sanitizeItemTextDocument`, the limits |
| `src/lib/pm/mention-token.ts` | `mentionToken`, `MAX_MENTIONS_PER_TEXT` |
| `src/lib/pm/link-uri.ts`, `src/lib/pm/ref-id.ts` | The link schemes and the reference id rule |

## Decisions

- **The sanitiser is the module's, not added to `src/lib/security/sanitize.ts`.**
  Platform's sanitiser is HTML-shaped and every legacy writer reads it; the
  JSON profile serves only the module, so it lives in the module and reuses
  Platform's `sanitizePlainText` and `sanitizeUrlText` unchanged (they are
  byte-identical to Islestone's copies).
- **Renamed `sanitizeItemTextDocument`.** Islestone's name,
  `sanitizeRichTextDocument`, reads as a sibling of Platform's
  `sanitizeRichTextHtml`; the module's name says whose set it checks.
- **Only the item-text subset of Islestone's page schema.** The page blocks
  (callouts, toggles, tables, the table of contents, images, item and page
  references) arrive with pages (A24 to A27), in a schema module of their own.
