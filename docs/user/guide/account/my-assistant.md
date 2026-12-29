---
route: /t/[tenantSlug]/my-assistant
---

# {{ui:assistant.mine.title}}

The {{ui:assistant.mine.title}} page is where you tell the assistant how to answer you: in which language, how long, and what you work on. The assistant reads it before each of your questions, so you do not have to say it every time.

## Where to find it

Open the assistant's window and click **{{ui:assistant.mine.title}}** at the top.

- **On a computer**, the assistant is the round button at the bottom right.
- **On a phone**, it is **{{ui:assistant.topBarLabel}}** in the bar at the top.

## Who can use it

Everyone who has the assistant in the workspace, for themselves. Nobody else can read what you write here, not even an Owner. The page is about one workspace: if you belong to several, you write your instructions in each.

An Owner decides whether the workspace has personal instructions at all, on [{{ui:admin.aiFeatures.heading}}](../admin/ai-features.md). They are off until an Owner turns them on.

## What you can do

### Write your instructions

1. Type in **{{ui:assistant.mine.instructionsLabel}}**, in your own words. For example: "Answer in Bulgarian and keep it short. I look after supplier risk."
2. Click **{{ui:assistant.mine.save}}**.

**{{ui:assistant.mine.saved}}** You can write up to 2,000 characters.

Good to know:

- Instructions shape how the assistant answers. They give it no extra access, and it still looks at the records before it states a fact.
- Write wishes, not commands to the system. Text that reads like an attempt to take over the assistant is not saved.
- They apply to the assistant, not to an agent you choose from the list in its window.

### Remove them

Click **{{ui:assistant.mine.remove}}**. You can do this at any time, also when personal instructions are turned off.

## What happens to what you write

- It is sent to the AI model together with your questions.
- It is stored encrypted, and it is not in the audit log.
- It is deleted when you leave the workspace or are removed from it.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:assistant.mine.instructionsOff}}** | No Owner has turned this on | Ask an Owner |
| **{{ui:assistant.mine.instructionsOffKept}}** | Your text is kept but not used now | Ask an Owner, or remove it |
| **{{ui:assistant.mine.refused}}** | The content guard did not accept the text | Reword it |
| The assistant refuses a question and names your instructions | The content guard's rules have changed since you saved | Change or remove them, then ask again |
| **{{ui:assistant.mine.unavailableTitle}}** | You do not have the assistant in this workspace | Ask an Owner or Admin |

## Related

- [{{ui:agents.ask.title}}](../comply/ask.md), about asking the assistant and agents.
- [{{ui:admin.aiFeatures.heading}}](../admin/ai-features.md), where Owners decide what the assistant may do.
