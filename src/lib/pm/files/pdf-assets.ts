/**
 * Where the PDF preview's worker is served from (Islestone module A31c;
 * Islestone's `src/lib/files/pdf-assets.ts`, sub-phase 4.4b, same licensor; its
 * owner decision 459). PDFs are drawn in the browser by pdf.js (`pdfjs-dist`,
 * Apache-2.0), whose worker comes from this app's own origin, as the page's
 * `worker-src` asks, never from a CDN. The file is the installed package's
 * minified worker, committed under `public/vendor/pdfjs/<version>/` by
 * `npm run pdfjs:vendor`; `tests/guards/pm-pdfjs-worker-vendored.test.ts` fails
 * while the two differ. Client-safe.
 */

/** The pinned `pdfjs-dist` (package.json). */
export const PDFJS_VERSION = '6.5.438';

/** What the preview hands pdf.js (`GlobalWorkerOptions.workerSrc`). */
export const PDF_WORKER_SRC = `/vendor/pdfjs/${PDFJS_VERSION}/pdf.worker.min.js`;
