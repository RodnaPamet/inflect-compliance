// k6: the search box, used by several people at once (Islestone module H8).
//
//   k6 run tests/load/pm-search.js
//
// Each turn asks what the box asks at once: the work items and projects, and the
// files by name. The words are of the seed's own lists, in both languages, mostly
// in forms the stored text does not have, and one is a key. Needs the scale seed
// and PM_FILES=1: tests/load/README.md, "The project module".
import http from 'k6/http';
import { sleep } from 'k6';
import { answers, api, asked, openWorkspace, optionsFor, summaryOf, target } from './lib/pm.js';

const WORDS = ['задачата проекта', 'invoices', 'договорите', 'AB-17', 'release', 'срокове', 'customer payment', 'доставка'];
const FILE_WORDS = ['договорите', 'invoices', 'фактура', 'report'];

export const options = optionsFor(['search', 'search-files']);
export const setup = openWorkspace;
export const handleSummary = summaryOf('pm-search');

export default function search(data) {
    const q = (words) => encodeURIComponent(words[(__VU + __ITER) % words.length]);
    const [found, files] = http.batch([
        ['GET', api(`/search?q=${q(WORDS)}&limit=20`), null, asked(data, 'search')],
        ['GET', api(`/search/files?q=${q(FILE_WORDS)}&limit=20`), null, asked(data, 'search-files')],
    ]);
    answers(found, 'search', 200, (body) => body.hits.length > 0);
    // None is what a deployment with files closed answers, without a search.
    answers(files, 'search-files', 200, (body) => body.hits.length > 0);
    sleep(target.pause);
}
