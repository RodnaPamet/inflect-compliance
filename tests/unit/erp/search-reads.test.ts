/**
 * What ERP's search in the command palette may read (#6957): the tables of the
 * five kinds of record it finds, and nothing of the bank, payments, cash, tax,
 * filings, closes, documents or people. The reviews of those desks say that no
 * search finds them; this holds it, for a table added to the file later too.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { codeOf } from '../../helpers/source-blocks';

const code = codeOf(readFileSync(path.resolve(__dirname, '../../../src/app-layer/usecases/erp/search.ts'), 'utf8'));
const named = (pattern: RegExp) => [...new Set([...code.matchAll(pattern)].map((m) => m[1]))].sort();

it('reads the tables of the five kinds of record it finds, and no other', () => {
    expect(named(/\bdb\.(\$?\w+)/g)).toEqual(['$queryRawUnsafe', 'erpAccount', 'erpBook', 'erpItem', 'fixedAsset']);
    expect(named(/\b(?:FROM|JOIN) "(\w+)"/g)).toEqual(['ErpCustomer', 'ErpPurchaseOrder', 'ErpSalesOrder', 'ErpSupplier']);
});

it('takes no read from another file: every usecase it imports is the policy’s', () => {
    expect(named(/from '(\.[^']*|@\/app-layer\/usecases[^']*)'/g)).toEqual(['./policy']);
});
