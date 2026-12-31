/**
 * The sample project in English (Islestone module 8.2). What stands between
 * “ ” is a label of the product or a name in the sample itself;
 * `tests/unit/pm-sample-project-texts.test.ts` holds both to what they name.
 */
import type { SampleTexts } from './plan';

export const SAMPLE_EN: SampleTexts = {
    projectName: 'Sample project: a new website',
    keyPrefix: 'SAMPLE',
    teamName: 'Sample team',
    states: { backlog: 'Backlog', todo: 'Todo', inProgress: 'In progress', inReview: 'In review', done: 'Done', cancelled: 'Cancelled' },
    cycleName: 'First two weeks',
    milestoneName: 'The site is live',
    items: {
        start: {
            title: 'Start here: this project is a sample',
            description: [
                'Nothing in this project is real work. Change anything you like, and delete the project when you have seen enough: the button is at the top of the project’s page.',
                'This item is assigned to you, so it stands under “Assigned to me” on your home page. Move it to “Done” when you have read it.',
                'The project’s page shows its items as a “List”, a “Board”, a “Timeline” or a “Calendar”. The page “About this sample project”, under “Pages”, walks you through the rest.',
            ],
        },
        pages: {
            title: 'Agree which pages the site needs',
            description: ['Home, what we do, prices and contact. The shop can wait.', 'This item is done, so the cycle it belongs to already counts one finished item.'],
        },
        text: {
            title: 'Write the text of the home page',
            description: [
                'Three short paragraphs: who we are, what we make and how to reach us.',
                'This item is in progress. Drag its card on the “Board”, or change its “State” here, and the cycle’s numbers follow.',
            ],
        },
        design: {
            title: 'Design the home page',
            description: [
                'One drawing for a phone and one for a wide screen.',
                'The design waits for the text, so this item is blocked by another. The “Timeline” draws a line between the two. Change the dates of the first one there, and you see what else would move before anything does.',
            ],
        },
        form: {
            title: 'Build the contact form',
            description: ['Whoever writes to us should get an answer within one working day.', 'Work that is too big for one item has “Sub-items”. This one has three, and shows how many of them are done.'],
        },
        map: {
            title: 'The map shows our old address',
            description: ['The pin is still on the street we moved from.', 'A bug that came in on the way, and in no cycle yet. Choose the current one in the “Cycle” field, and it counts there.'],
        },
        check: {
            title: 'Go through the checklist',
            description: [
                'The project has a checklist, “Before the site goes live”. Open it under “Checklists” at the top of the project’s page, and choose “Start a checklist record” to fill it in.',
                'A check that fails can open a work item of its own.',
            ],
        },
        live: {
            title: 'Put the site live',
            description: ['Tell the team an hour before.', 'This is the last item of the milestone “The site is live”. “Milestones”, at the top of the project’s page, shows what is left until then.'],
        },
        view: {
            title: 'Save a view of your own',
            description: ['Filter the project’s items, by priority for example, and choose “Save view”. It is yours alone until you share it, and you find it again under “Views”.'],
        },
    },
    formSubItems: ['Ask for a name, an email address and a message', 'Thank the person once the form is sent', 'Send each message to the office mailbox'],
    checklist: {
        name: 'Before the site goes live',
        description: 'Part of the sample project. Go through it on the day before.',
        sections: [
            {
                title: 'Content',
                signOffRequired: false,
                checks: [
                    { title: 'A second person has read every page', guidance: 'Whoever wrote a page no longer sees its mistakes.', failNeedsWorkItem: false },
                    { title: 'The prices are this year’s', guidance: null, failNeedsWorkItem: true },
                ],
            },
            {
                title: 'On the site',
                signOffRequired: true,
                checks: [
                    { title: 'A message from the contact form reaches the office mailbox', guidance: 'Send one from outside the office.', failNeedsWorkItem: true },
                    { title: 'Every page reads well on a phone', guidance: null, failNeedsWorkItem: true },
                ],
            },
        ],
    },
    page: {
        title: 'About this sample project',
        blocks: [
            { paragraph: ['This project is a sample. It shows how work is kept here, and nothing in it is real, so change whatever you like.'] },
            { heading: 'What to look at' },
            {
                list: [
                    [{ item: 'start' }, ' is assigned to you, so it stands on your home page.'],
                    ['The cycle “First two weeks” holds ', { item: 'text' }, ' and ', { item: 'design' }, '. A cycle is a short stretch of a team’s work, with a first and a last day.'],
                    [{ item: 'design' }, ' is blocked by ', { item: 'text' }, '. Open the “Timeline” to see the line between them.'],
                    [{ item: 'form' }, ' has three sub-items.'],
                    [{ item: 'check' }, ' goes with the checklist “Before the site goes live”.'],
                    [{ item: 'live' }, ' is the last item of the milestone “The site is live”.'],
                ],
            },
            { heading: 'This page' },
            { paragraph: ['Several people can write on a page at the same time. Type / for a heading, a table or the name of a work item, like those above, and @ for the name of a person.'] },
            { heading: 'When you have seen enough' },
            { paragraph: ['Whoever may delete projects finds “Delete the sample project” at the top of the project’s page. Everything in it goes with it, and nothing else in the workspace changes.'] },
        ],
    },
};
