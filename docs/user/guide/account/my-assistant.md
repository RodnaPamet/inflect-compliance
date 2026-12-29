---
route: /t/[tenantSlug]/my-assistant
---

# {{ui:assistant.mine.title}}

The {{ui:assistant.mine.title}} page holds what the assistant has from you: your saved chats, your instructions about how it should answer you, and what it remembers about you. It has four parts: **{{ui:assistant.mine.tabs.chats}}**, **{{ui:assistant.mine.tabs.instructions}}**, **{{ui:assistant.mine.tabs.memory}}** and **{{ui:assistant.mine.tabs.data}}**.

## Where to find it

Open the assistant's window and click **{{ui:assistant.mine.title}}** at the top.

- **On a computer**, the assistant is the round button at the bottom right.
- **On a phone**, it is **{{ui:assistant.topBarLabel}}** in the bar at the top.

## Who can use it

Everyone who has the assistant in the workspace, for themselves. Nobody else can read what is here, not even an Owner. The page is about one workspace: if you belong to several, each has its own.

An Owner decides whether the workspace has saved chats, personal instructions and memory at all, on [{{ui:admin.aiFeatures.heading}}](../admin/ai-features.md). All are off until an Owner turns them on.

## What you can do

### Find a chat and go on from it

Each question you ask in the assistant's window is saved with its answer. The window says so, and for how long.

1. Open **{{ui:assistant.mine.tabs.chats}}**. Your newest chats are at the top.
2. To find an older one, type a word from it in **{{ui:assistant.mine.chats.searchLabel}}** and click **{{ui:assistant.mine.chats.search}}**. It looks in your questions and in the answers.
3. Click **{{ui:assistant.mine.chats.open}}**. The chat opens in the assistant's window, and you can ask the next question.

The answers are as they were that day. Ask again for what is true now.

You can also just ask: "What did we say last week about backups?" The assistant looks in your saved chats, and in nobody else's.

A question you asked an agent is there too, with the agent's answer.

### Delete chats

- **One:** click **{{ui:assistant.mine.chats.delete}}** beside it. You have a few seconds to undo.
- **All:** click **{{ui:assistant.mine.chats.deleteAll}}** and confirm. This cannot be undone.

### Stop saving

Under **{{ui:assistant.mine.chats.switch}}**, click **{{ui:assistant.mine.switch.turnOff}}**. {{ui:assistant.mine.chats.switchDescription}}

### Write your instructions

The assistant reads them before each of your questions, so you do not have to say it every time.

1. Type in **{{ui:assistant.mine.instructionsLabel}}**, in your own words. For example: "Answer in Bulgarian and keep it short. I look after supplier risk."
2. Click **{{ui:assistant.mine.save}}**.

**{{ui:assistant.mine.saved}}** You can write up to 2,000 characters.

Good to know:

- Instructions shape how the assistant answers. They give it no extra access, and it still looks at the records before it states a fact.
- Write wishes, not commands to the system. Text that reads like an attempt to take over the assistant is not saved.
- They apply to the assistant, not to an agent you choose from the list in its window.

### Remove them

Click **{{ui:assistant.mine.remove}}**. You can do this at any time, also when personal instructions are turned off.

### Let it remember things about you

Tell the assistant something lasting about yourself while you ask, for example: "I look after ISO 27001 for the Sofia office. Which controls are late?" It keeps your own words and shows them under your question. Click **{{ui:assistant.remembered.undo}}** there if you do not want it kept.

It reads everything it remembers before each of your later questions.

- It keeps only what you type in the question itself. It never takes a memory from a record, a file or its own answers.
- It keeps statements, not orders. A wish such as "always answer in Bulgarian" belongs in your instructions.
- It refuses telephone numbers, what is about other people, and passwords and keys it recognises. It is told not to keep health, religion and other private matters. Do not write them here yourself.

### See and change what it remembers

Open **{{ui:assistant.mine.tabs.memory}}**. Each memory says whether you wrote it or it came from a question.

- **Correct one:** click **{{ui:assistant.mine.memory.edit}}**, change it and click **{{ui:assistant.mine.memory.editSave}}**.
- **Delete one:** click **{{ui:assistant.mine.memory.delete}}**. You have a few seconds to undo.
- **Delete all:** click **{{ui:assistant.mine.memory.deleteAll}}** and confirm. This cannot be undone.
- **Keep a copy:** click **{{ui:assistant.mine.memory.download}}**. You get a text file, one memory on each line.
- **Stop it:** under **{{ui:assistant.mine.memory.switch}}**, click **{{ui:assistant.mine.switch.turnOff}}**. Nothing is used or added until you turn it on again, and what is there stays.

There is room for 50 memories of up to 300 characters, and 6,000 characters altogether.

### Add memories, or bring them from another AI assistant

1. Click **{{ui:assistant.mine.memory.add}}**.
2. Write one memory on each line. To bring them from another assistant, copy the request under **{{ui:assistant.mine.memory.importTitle}}**, send it there, and paste the answer.
3. Click **{{ui:assistant.mine.memory.check}}**. You see which lines can be remembered, and why the others cannot.
4. Save them.

### Download everything, or delete everything

Open **{{ui:assistant.mine.tabs.data}}**.

- **{{ui:assistant.mine.data.downloadTitle}}:** you get one text file with your instructions, memories and chats. It is made in your browser, so keep it somewhere safe: it is no longer protected by the product. A chat you can no longer open is in it without its answers, and a question to an agent without the agent's answer.
- **{{ui:assistant.mine.data.deleteTitle}}:** all of it is deleted when you confirm. This cannot be undone. Your switches stay as you set them, so chats are saved again if saving is on.

## What happens to what you write

- Your instructions and what the assistant remembers about you are sent to the AI model together with your questions. A saved chat is sent when you go on from it. Parts of others are sent when the assistant looks in them for your question.
- Everything here is stored encrypted, and is not in the audit log. The AI decision log keeps its own short record of each answer, as it does without saved chats.
- Each chat is deleted 30, 90 or 365 days after its last question, as the Owner chose. The page says which.
- All of it is deleted when you leave the workspace or are removed from it.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:assistant.mine.chats.off}}** | No Owner has turned this on | Ask an Owner |
| **{{ui:assistant.mine.chats.offKept}}** | Your chats are kept, and new ones are not | Read or delete them |
| **{{ui:assistant.mine.chats.closed}}** | Something you could see or do in that part of the product when you had the chat is no longer yours | Ask an Owner or Admin if you should have it, or delete the chat |
| **{{ui:assistant.mine.chats.partial}}** | You have more chats than one search looks through | Use a more exact word |
| **{{ui:assistant.saved.not}}** | The answer is on your screen only | Copy what you need |
| **{{ui:assistant.mine.instructionsOff}}** | No Owner has turned this on | Ask an Owner |
| **{{ui:assistant.mine.instructionsOffKept}}** | Your text is kept but not used now | Ask an Owner, or remove it |
| **{{ui:assistant.mine.refused}}** | The content guard did not accept the text | Reword it |
| The assistant refuses a question and names your instructions | The content guard's rules have changed since you saved | Change or remove them, then ask again |
| **{{ui:assistant.mine.memory.off}}** | No Owner has turned this on | Ask an Owner |
| **{{ui:assistant.mine.memory.offKept}}** | Your memories are kept but not used now | Ask an Owner, or delete them |
| **{{ui:assistant.mine.memory.reason.NO_ROOM}}** | You have 50 memories, or 6,000 characters | Delete or shorten some |
| The assistant refuses a question and names what it remembers | The content guard's rules have changed since it was kept | Delete what it may be, then ask again |
| **{{ui:assistant.mine.data.downloadFailed}}** | A part could not be read, so no file was saved | Try again |
| **{{ui:assistant.mine.unavailableTitle}}** | You do not have the assistant in this workspace | Ask an Owner or Admin |

## Related

- [{{ui:agents.ask.title}}](../comply/ask.md), about asking the assistant and agents.
- [{{ui:admin.aiFeatures.heading}}](../admin/ai-features.md), where Owners decide what the assistant may do.
