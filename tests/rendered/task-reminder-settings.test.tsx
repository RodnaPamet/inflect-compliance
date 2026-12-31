/**
 * The time zone setting on the Notifications page, in the two places it
 * matters: beside task reminders, and in an audit firm, where no reminder
 * comes and only My day follows it. It was hidden there, while My day said
 * which zone it counted by.
 */
import * as React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../messages/en.json';
import { TaskReminderSettings } from '@/components/notifications/TaskReminderSettings';

const view = (over: object) => ({
    available: true, remindersApply: true, timeZone: 'Europe/Sofia', defaultTimeZone: 'Europe/Sofia', quietHours: null, ...over,
});
function show(body: object) {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => body }) as never;
    return render(
        <NextIntlClientProvider locale="en" messages={en}>
            <TaskReminderSettings url="/x" />
        </NextIntlClientProvider>,
    );
}
const words = en.notifications.taskReminders;

it('offers an audit firm the zone My day counts by, and nothing about reminders', async () => {
    show(view({ remindersApply: false }));
    expect(await screen.findByRole('heading', { name: words.myDayTitle })).toBeInTheDocument();
    expect(screen.getByText(words.timeZone)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText(words.hint)).toBeNull();
});

it('keeps the reminders, with quiet hours, where a module’s tasks are read', async () => {
    show(view({}));
    expect(await screen.findByRole('heading', { name: words.title })).toBeInTheDocument();
    expect(screen.getByRole('switch')).toBeInTheDocument();
});

it('shows nothing where nothing follows it', async () => {
    const { container } = show(view({ available: false, remindersApply: false }));
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
});
