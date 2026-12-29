---
name: implement
description: Implement and independently review a GitHub issue, then open a draft PR linked to the issue.
---

Follow the repository's `AGENTS.md` for every commit created by this skill. Use Conventional
Commits: `type(scope): description`, with an optional scope and a concise, imperative summary
(for example, `fix(scoring): handle missing player stats`).

1. Read the GitHub issue at the supplied URL. Before editing, create a feature branch with a Conventional Commits-style name such as `feat/issue-123-short-summary`.
2. Implement the issue and run the repository's relevant checks.
3. After the initial implementation, launch a code-review subagent with `openai/gpt-6-luna#max`. Give it the issue requirements and ask it to review all implementation changes, including new untracked files, and report findings without editing.
4. Validate each finding against the code and the issue requirements. Apply the valid fixes and rerun the relevant checks.
5. Commit only the implementation changes, then push the feature branch.
6. Open a draft PR with a concise Conventional Commits title in `type(scope): description` format
   (for example, `feat(league): add reusable Yahoo league setup`) and a brief description of what
   changed and why. If the branch already has an open PR, reuse it, update its title to follow the
   same format, and preserve its existing description.
7. When the GitHub issue is available, link it in the PR description. Use `Closes #123` (or
   `Closes owner/repo#123` for a different repository) when the PR fully resolves the issue and
   targets the default branch. Otherwise, include the issue URL as a reference and use GitHub's
   Development link if available. Avoid adding a duplicate link.
8. Summarize the implementation, review fixes, and check results. Report the PR URL and whether
   the issue was linked. If pushing, opening the PR, or linking the issue is blocked, say why.
