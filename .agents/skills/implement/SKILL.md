---
name: implement
description: Implement a GitHub issue on a feature branch, get an independent code review, and apply validated findings.
---

1. Read the GitHub issue at the supplied URL. Before editing, create a feature branch with a Conventional Commits-style name such as `feat/issue-123-short-summary`.
2. Implement the issue and run the repository's relevant checks.
3. After the initial implementation, launch a code-review subagent with `openai/gpt-6-luna#max`. Give it the issue requirements and ask it to review all implementation changes, including new untracked files, and report findings without editing.
4. Validate each finding against the code and the issue requirements. Apply the valid fixes and rerun the relevant checks.
5. Summarize the implementation, review fixes, and check results. Leave the changes uncommitted on the feature branch for the user to review.
