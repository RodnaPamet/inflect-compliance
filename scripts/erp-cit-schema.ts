/**
 * Print НАП's file layout for the yearly corporate tax return as the tree the
 * app writes by (Inflect Business P35.2).
 *
 *   npx tsx scripts/erp-cit-schema.ts
 *
 * A new year: put НАП's XSD beside the 2025 one under tests/fixtures/erp-cit,
 * read what changed, then add it here.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dec92Tree, DEC92_PARTS, printDec92Tree } from '../src/lib/erp/cit/xml/xsd-tree';

const file = 'dec92_2025_public.xsd';
const bytes = readFileSync(`tests/fixtures/erp-cit/${file}`);
const source = new TextDecoder('windows-1251').decode(bytes);
writeFileSync('src/lib/erp/cit/xml/schema-2025.generated.ts', printDec92Tree(dec92Tree(source, DEC92_PARTS), {
    file, sha256: createHash('sha256').update(bytes).digest('hex'), constant: 'DEC92_2025',
}));
