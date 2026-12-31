/**
 * Canonical dropdown rule — NO dropdown truncates an OPTION NAME.
 *
 * Every "dropdown" option list in the app renders the option's FULL label
 * (wrap, never `truncate` / `text-ellipsis` / `line-clamp`, and never a JS
 * `truncate(label, N)` from `@/lib/text-utils`). This ratchet locks that form
 * at every segregated surface so a future edit can't silently re-introduce
 * option-name clipping.
 *
 * SCOPE: the OPEN option list only. A dropdown TRIGGER (the button showing the
 * already-selected value) is width-constrained chrome and MAY still truncate —
 * those sites are deliberately untouched and not asserted here.
 *
 * Native `<select>` elements are exempt: the browser renders their option text
 * in full natively (no app-controlled truncation), so there is nothing to lock.
 *
 * Companion behavioural proof for the shared Combobox (both branches):
 * tests/rendered/dropdown-option-no-truncation.test.tsx.
 */
import * as fs from "node:fs";
import * as path from "node:path";

// #2246 Class A — `codeOf` masks comments at the READ SEAM, so a guard can no
// longer be satisfied by a COMMENT naming the thing its assertion is about.
// Applied here rather than per assertion so a new `expect(read(...))` inherits
// it. String literals are KEPT: masking them would silently empty assertions
// that harvest codes or ids from source. Every path this file reads is a
// TypeScript-alike (re-derived per file, not assumed from the directory), so
// `codeOf` is the right lexer and no language split is needed.
import { codeOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, "../..");
const read = (p: string) => codeOf(fs.readFileSync(path.join(ROOT, p), "utf8"));

const TRUNCATING_CLASS = /\b(truncate|text-ellipsis|line-clamp-\d+)\b/;

describe("Dropdowns never truncate an option name", () => {
    // A short list and a long one (virtualized) draw the same row.
    describe("shared Combobox (option row)", () => {
        const src = read("src/components/ui/combobox/option-row.tsx");
        it("the option label span wraps (break-words), not truncate", () => {
            // The `{option.label}` renderer span.
            expect(src).toMatch(/"grow break-words"/);
            expect(src).not.toMatch(TRUNCATING_CLASS);
        });
        it("option rows wrap (no whitespace-nowrap)", () => {
            expect(src).not.toMatch(/whitespace-nowrap/);
        });
    });

    describe("shared Combobox (panel)", () => {
        const src = read("src/components/ui/combobox/combobox-panel.tsx");
        it('the "Create …" option row wraps, not truncate', () => {
            expect(src).toMatch(/<div className="grow break-words">/);
            expect(src).not.toMatch(TRUNCATING_CLASS);
        });
    });

    describe("shared Combobox (virtualized path)", () => {
        const src = read("src/components/ui/combobox/virtualized-options.tsx");
        it("draws the shared row, with no truncating class of its own", () => {
            expect(src).toMatch(/<OptionRow\b/);
            expect(src).not.toMatch(TRUNCATING_CLASS);
            expect(src).not.toMatch(/whitespace-nowrap/);
        });
        it("row height is variable (getItemSize) so wrapped rows fit", () => {
            // A fixed itemSize would clip wrapped labels to one row's height.
            expect(src).toMatch(/itemSize=\{getItemSize\}/);
        });
    });

    describe("Filter system — value option list", () => {
        // One menu for the picker and for the pill of a filter that is on.
        const src = read("src/components/ui/filter/filter-option-menu.tsx");
        it("option labels render in full (no truncate, in JS or in CSS)", () => {
            expect(src).not.toMatch(/truncate/);
            expect(src).toMatch(/className="flex-1 break-words"/);
        });
    });

    describe("Filter system — filter/category option list", () => {
        const src = read("src/components/ui/filter/filter-select.tsx");
        it("option labels render in full (no JS truncate on the label)", () => {
            expect(src).not.toMatch(/truncate\(\s*label/);
            expect(src).toMatch(/className="flex-1 break-words"/);
        });
        it("no longer imports the truncate helper (only used for options here)", () => {
            expect(src).not.toMatch(/import \{ truncate \} from "@\/lib\/text-utils"/);
        });
    });

    describe("Column / filter-card gear (checklist)", () => {
        const src = read("src/components/ui/checklist-gear-button.tsx");
        it("the item label wraps, not truncate", () => {
            expect(src).toMatch(/<span className="break-words">\{item\.label\}<\/span>/);
            expect(src).not.toMatch(/<span className="truncate">\{item\.label\}/);
        });
    });

    describe("Shared Popover.Item (menu option primitive)", () => {
        const src = read("src/components/ui/popover.tsx");
        it("the menu-item label wraps, not truncate", () => {
            expect(src).toMatch(/<span className="flex-1 break-words">\{children\}<\/span>/);
            expect(src).not.toMatch(/<span className="flex-1 truncate">\{children\}/);
        });
    });

    describe("Org module switcher rows", () => {
        const src = read("src/components/modules/OrgModuleSwitcher.tsx");
        it("the product/module row labels wrap, not truncate", () => {
            // Option rows. The trigger's current-org `<p ... truncate>` is
            // allowed (constrained chrome, not an option).
            expect(src).not.toMatch(/<span className="flex-1 truncate">/);
        });
    });

    // Both top-bar pills and the phone's account menu draw these rows.
    describe("Tenant / workspace switcher rows", () => {
        const src = read("src/components/layout/tenant-switcher.tsx");
        it("the workspace/org row labels wrap, not truncate", () => {
            // Option rows (slug + role) now wrap. The trigger keeps its own
            // `max-w-trunc-tight truncate` — that's allowed (not an option).
            expect(src).not.toMatch(/truncate text-content-emphasis/);
            expect(src).not.toMatch(/truncate text-\[10px\]/);
        });
    });

    // ── Second wave: surfaces the first pass missed (the user still saw
    // truncated options). Command palettes and the notifications
    // bell are all selectable option lists in a dropdown. ──

    describe("Command palette (⌘K) option lists", () => {
        const src = read("src/components/command-palette/command-palette.tsx");
        it("command / result / shortcut / recent labels wrap, not truncate", () => {
            // The four option-label spans (nav+action items, entity results,
            // shortcut descriptions, recent items) all wrap now.
            expect(src).not.toMatch(/flex-1 truncate"/);
            expect(src).not.toMatch(/className="truncate">\{(s\.description|item\.title)\}/);
            expect(src).toMatch(/min-w-0 flex-1 break-words">\{c\.label\}/);
            // The result label is looked up in the reader's language (#5996),
            // so the span's child is the lookup, not the bare `r.primary`.
            expect(src).toMatch(/min-w-0 flex-1 break-words">\{hitTitle\(tc, r\.kind, r\.primary\)\}/);
        });
    });

    describe("Canvas command palette (/ on the process canvas)", () => {
        const src = read("src/components/processes/CanvasCommandPalette.tsx");
        it("command label + description wrap, not truncate", () => {
            expect(src).toMatch(/<span className="break-words">\s*\{cmd\.label\}/);
            expect(src).not.toMatch(/<span className="truncate">\s*\{cmd\.label\}/);
            expect(src).not.toMatch(/truncate text-\[10px\] text-content-subtle">\s*\{cmd\.description\}/);
        });
    });

    describe("Notifications bell dropdown items", () => {
        const src = read("src/components/layout/notifications-bell.tsx");
        it("the notification title wraps, not truncate", () => {
            expect(src).not.toMatch(/truncate text-sm font-medium text-content-emphasis/);
            expect(src).toMatch(/break-words text-sm font-medium text-content-emphasis/);
        });
    });

    // A small in-memory regression proof that the matcher actually catches a
    // truncating option label — so the structural checks above can't silently
    // pass against a future class rename.
    it("the truncation matcher catches a truncating class", () => {
        expect('grow truncate text-sm').toMatch(TRUNCATING_CLASS);
        expect('flex-1 break-words').not.toMatch(TRUNCATING_CLASS);
    });
});
