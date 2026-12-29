/**
 * The types of the generated Prisma client, said without saying them twice.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT TAKES THE ROOM
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * For every relation, Prisma writes out four input types of the model at its other
 * end, each a copy of a type that is there already, less the relation itself:
 *
 *     export type TenantCreateWithoutRisksInput = { …every field of TenantCreateInput but `risks`… }
 *
 * `Tenant` has a relation to nearly every model, so each new model adds four copies
 * of a type that grew by a line, and one line to each copy before it. On 29 December
 * 2026, at 715 models, that was 155 of the file's 219 MB, and reading it took a third
 * of the memory of the whole type check (#6936).
 *
 * Here each copy is read as what it is: `Omit<TenantCreateInput, 'risks'>`. Only where
 * that is exactly so: the copy has to be the other type's lines, in their order, less
 * at least one, and each line that is missing has to be a field. Any other type stays
 * as it was written, so a client written otherwise by a later Prisma only takes the
 * room again.
 *
 * Nothing in `node_modules` is changed. `scripts/typecheck.mjs` hands this to the
 * compiler in place of the file's text.
 */

/** The file with the types of every model. */
export const PRISMA_TYPES = /[\\/]\.prisma[\\/]client[\\/]index\.d\.ts$/;

/** A type of the namespace `Prisma`: its name, and its fields a line each. */
const INPUT_TYPE = /^ {2}export type (\w+) = \{\n((?: {4}[^\n]*\n)*) {2}\}\n/gm;
/** `RiskCreateWithoutTenantInput` is `RiskCreateInput` without its `tenant`. */
const COPY = /^(\w+?(?:UncheckedCreate|UncheckedUpdate|Create|Update))Without\w+Input$/;
const FIELD = /^ {4}(\w+)\??:/;

/** The fields of `whole` that `part` lacks; null unless `part` is `whole` less at least one field. */
function lacks(whole, part) {
    const fields = [];
    let at = 0;
    for (let from = 0; from < whole.length; ) {
        const line = whole.slice(from, whole.indexOf('\n', from) + 1);
        from += line.length;
        if (part.startsWith(line, at)) {
            at += line.length;
            continue;
        }
        const field = FIELD.exec(line)?.[1];
        if (!field) return null;
        fields.push(field);
    }
    return at === part.length && fields.length > 0 ? fields : null;
}

/** `text` with every copy said as the type it was copied from, less its fields; and how many there were. */
export function sayOnce(text) {
    const bodies = new Map();
    for (const [, name, body] of text.matchAll(INPUT_TYPE)) bodies.set(name, body);
    let copies = 0;
    const said = text.replace(INPUT_TYPE, (written, name, body) => {
        const source = COPY.exec(name)?.[1];
        const whole = source && bodies.get(`${source}Input`);
        const fields = whole ? lacks(whole, body) : null;
        if (!fields) return written;
        copies += 1;
        return `  export type ${name} = Omit<${source}Input, ${fields.map((field) => `'${field}'`).join(' | ')}>\n`;
    });
    return { text: said, copies };
}
