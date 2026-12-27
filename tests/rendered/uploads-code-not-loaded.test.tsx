/**
 * A page whose own code for large files does not load: the line dropped, or the
 * tab was open over a release and the server no longer has those files.
 */
import { act, render, screen } from '@testing-library/react';

import { UploadsHost } from '@/components/upload-panel/UploadsHost';
import { sendInPieces, setPanelWanted } from '@/lib/upload/any-size';
import { bigFile, UPLOADS } from '../helpers/uploads-server';

let mockLocale: 'en' | 'bg' = 'en';
let mockLost = true;
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('@/lib/upload/upload-queue', () => { throw new Error('Loading chunk 4821 failed.'); });
jest.mock('@/components/upload-panel/UploadsPanel', () => {
    if (mockLost) throw new Error('Loading chunk 77 failed.');
    return { UploadsPanel: () => <p>The panel</p> };
});

it.each([['en', /^The page could not start sending the file\./], ['bg', /^Страницата не успя да започне/]] as const)(
    'says it in the page’s language (%s), not in the loader’s words', async (locale, words) => {
        mockLocale = locale;
        render(<UploadsHost uploadsPaths={[UPLOADS]} />);
        await expect(sendInPieces(UPLOADS, bigFile(), { purpose: 'EVIDENCE_FILE' })).rejects.toThrow(words);
    },
);

it('leaves the page standing when only the panel is missing, and shows it once it loads', async () => {
    jest.useFakeTimers();
    render(<><p>The page</p><UploadsHost uploadsPaths={[UPLOADS]} /></>);
    await act(async () => { setPanelWanted(true); await jest.advanceTimersByTimeAsync(6000); });
    expect(screen.getByText('The page')).toBeInTheDocument();
    expect(screen.queryByText('The panel')).not.toBeInTheDocument();
    mockLost = false;
    await act(() => jest.advanceTimersByTimeAsync(6000));
    expect(screen.getByText('The panel')).toBeInTheDocument();
    jest.useRealTimers();
});
