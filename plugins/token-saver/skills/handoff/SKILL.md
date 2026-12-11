---
name: handoff
description: Write a handover for a fresh context, then the user runs /clear and the next session continues from it. Usage: /handoff [goal for the next session].
disable-model-invocation: true
---

# handoff

Hand this conversation over to a fresh context instead of compacting it.

1. Get this session's handover path:

```bash
node "${CLAUDE_SKILL_DIR}/../../hooks/handover.js" path "${CLAUDE_SESSION_ID}"
```

2. If the file exists, Read it first (the Write tool refuses a file changed since your last Read). Never append to it from a shell.
3. Rewrite it whole with the Write tool, under 80 lines, plain markdown: `## Goal` (the user's request in their words), `## State` (done / in progress, with evidence), `## Decisions` (each with why), `## Open items and risks`, `## Next step`, `## Key refs` (absolute paths, PR/ticket IDs, run IDs, profiles, branch). Facts only; mark anything unverified.
   - `## Next step`: the goal for the next session, which is `$ARGUMENTS`. If that is empty, the exact next command or edit of the current task.
   - Keep only what that goal needs: a focused handover beats a full history.
4. Do nothing else. End with: "Handover saved. Run /clear to continue in a fresh context; the handover loads automatically."
