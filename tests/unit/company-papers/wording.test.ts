/**
 * The company papers never say that the law is met (Inflect Business P38).
 *
 * The list is read by people who decide whether their company is safe, and a
 * finished task reads like an answer. So the words are held: nothing in either
 * language may call the company compliant, and every place that shows a finished
 * paper says what it does not prove.
 */
import bg from '../../../messages/bg.json';
import en from '../../../messages/en.json';
import { COMPANY_PAPER_KEYS } from '@/lib/company-papers/catalogue';

const texts = (node: unknown, path = ''): Array<[string, string]> =>
    typeof node === 'string' ? [[path, node]] : Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => texts(v, path ? `${path}.${k}` : k));

const CLAIMS = /complian|lawful|legally|certif|guarantee|fulfil|meets the law|съответств|законосъобраз|гарант|изпълнява закона|отговаря на закона|редовен/i;
/** The one sentence that names the law being met says that this does not show it. */
const DENIALS = new Set(['notProof', 'task.notProof']);

describe.each([['en', en.companyPapers, /does not prove/] as const, ['bg', bg.companyPapers, /не доказва/] as const])('%s', (_locale, words, denial) => {
    it('claims nothing', () => {
        const claims = texts(words).filter(([path, text]) => !DENIALS.has(path) && CLAIMS.test(text));
        expect(claims).toEqual([]);
        for (const path of DENIALS) expect(denial.test(texts(words).find(([p]) => p === path)?.[1] ?? '')).toBe(true);
    });

    it('words every paper of the list, and no other', () => {
        expect(Object.keys(words.papers).sort()).toEqual([...COMPANY_PAPER_KEYS].sort());
        for (const paper of Object.values(words.papers)) expect(Object.values(paper).every((text) => text.length > 3)).toBe(true);
    });
});
