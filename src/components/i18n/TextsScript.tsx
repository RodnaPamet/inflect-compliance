/**
 * The script tag of the texts' chunk (`MessagesProvider`), in the page's head.
 *
 * React takes over a page of the app once the texts are there: until then it holds
 * back the whole page, and a tap on a button does nothing and is not repeated.
 * Webpack asks for a chunk where the code that needs it runs, so the texts were
 * asked for only after every other script had run, and the page could be seen for a
 * second or more before it answered. Named in the HTML they load beside the other
 * scripts, and `import()` finds them loaded.
 *
 * A tag that fails is taken out of the page (`src/lib/failed-scripts.ts`), and webpack
 * then asks for the file itself.
 *
 * The file's name comes from the list of chunks that Next keeps for `next/dynamic`.
 * If it is not in there, the page has no tag and works as it did without one; that
 * a build has it is asserted by `tests/e2e/page-weight.spec.ts`.
 */
// Next's own handle on the request, as in `src/lib/i18n/use-bind-date-locale.ts`.
import { workAsyncStorage } from 'next/dist/client/components/server-async-storage';

import type { Locale } from '@/lib/locale-constants';

export function TextsScript({ locale, nonce }: { locale: Locale; nonce: string | undefined }) {
    const request = workAsyncStorage?.getStore();
    const chunk = Object.entries(request?.reactLoadableManifest ?? {}).find(([name]) =>
        name.endsWith(`/messages/${locale}.json`),
    )?.[1];
    return (chunk?.files ?? []).map((file) => (
        <script key={file} src={`${request?.assetPrefix ?? ''}/_next/${file}`} async nonce={nonce} />
    ));
}
