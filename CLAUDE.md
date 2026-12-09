# Working in this repository

Standing rules for any agent working here. They come from the owner.

## Decisions

- At a fork, pick one, say which and why in one line, and keep working. The owner speaks up only if they want the other way.
- Stop and ask only for what is the owner's alone: spending money, deleting something, going live (merging to `main`, pointing the live domain somewhere else), or anything that cannot be undone. Ask once, as the last line of the message, in plain words.
- Never repeat a question that has not been answered, and never mention that one is waiting. Do the work that does not depend on it.
- Keep a short "Calls I made" list at the top of the pull request description, so everything decided on the owner's behalf is in one place and any of it can be overruled.

## Reporting

- Plain words, short. Say what works now, what was checked, and what was not.
- Draft pull requests only. Never merge, and never close someone else's pull request, without being asked.

## Checks before calling anything done

- `npm test` (the `live-production-health-smoke` step needs the live site; CI runs it).
- For anything a person clicks, run the real page in a browser, not only the Node tests.
