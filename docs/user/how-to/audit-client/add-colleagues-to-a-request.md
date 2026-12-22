# Add colleagues to a request

If you are a manager, you can bring colleagues onto a request, so they can answer it too. You can also add yourself, which is how you start working on a request that was asked of somebody else.

## Before you start

- You need to be a **{{ui:admin.clientPeople.level.MANAGER}}**. A contributor cannot add anyone. Your audit firm sets your level.
- The request must be **{{ui:clientRequests.status.OPEN}}** or **{{ui:clientRequests.status.RETURNED}}**, and its audit must still be open.
- A request can be asked of at most five people at your company. If it already names five, you cannot add anyone.
- You can add only people at your company who have already accepted their invitation. To invite somebody new, ask your audit firm.
- Adding is all you can do: you cannot take anybody off a request. To change who answers it, ask your auditors.

## Steps

1. Click **{{ui:clientArea.requests}}** at the top of the page, and open the request.
2. At the bottom of the request's details, below **{{ui:requestPage.fact.askedOf}}**, click **{{ui:clientRequests.colleagues}}**. The {{ui:clientRequests.colleaguesTitle}} window opens. It says how many more people you can add.
3. In **{{ui:clientRequests.colleaguesLabel}}**, choose one or more people. The list leaves out the people already on the request, and it includes you if you are not on it.
4. Click **{{ui:clientRequests.colleaguesSave}}**.

## What happens next

- The people you added appear under **{{ui:requestPage.fact.askedOf}}**. Nobody who was already on the request is taken off.
- Each person you added is told on their bell that the request is now theirs, and can add files to it, submit it and comment on it.
- Your auditors are told that your company added people to the request.
- If you added yourself, the upload forms and **{{ui:clientRequests.submit}}** now appear for you. See [Answer a request](answer-a-request.md).

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| No **{{ui:clientRequests.colleagues}}** button | You are a contributor, the request has been submitted or accepted, its audit is completed or cancelled, or the firm has locked it | If the details show {{ui:clientRequests.restrictions.colleagues}}, ask your auditors to add the person. Otherwise, ask a manager at your company |
| The **{{ui:clientRequests.colleagues}}** button cannot be clicked | The request already names five people | Ask your auditors if somebody should be taken off |
| {{ui:clientRequests.colleaguesNone}} | Everyone who has accepted an invitation is already on the request | To bring in somebody new, ask your audit firm to invite them |
| {{ui:clientRequests.colleaguesLoadFailed}} | The list of your colleagues did not load | Close the window and click **{{ui:clientRequests.colleagues}}** again |
| **The audit firm decides who this evidence request is sent to.** | The firm locked the request while you were adding | Ask your auditors to add the person |
| **An evidence request can be sent to at most five people.** | Somebody else was added at the same moment | Reload the page and see who is on the request now |
| **Everyone you chose is already on this evidence request.** | The people you chose were added meanwhile | Reload the page. There is nothing more to do |
| **You can only add active people from your company to an evidence request.** | A person you chose no longer has access | Ask your audit firm about that person's access |
