# Umbrel Monorepo Agent Guide

## Skills

- Before starting work, check `.agents/skills/` for any skill relevant to the task. If a skill matches the work, read its `SKILL.md` and follow it.

## Worktrees

- Confirm the task scope, target repository, and base before editing. For this fork, fetch `origin` and use `origin/master` unless the task specifies a different base. Record the exact base commit.
- Use one task branch and one isolated worktree per assignment. Reuse an assigned worktree after checking its path, branch, and base. Otherwise, create one under `worktrees/`, named after its branch:

  ```sh
  git worktree add worktrees/<branch> -b <branch> origin/master
  ```

- Work outside the root checkout and leave other assignments' worktrees alone.
- Remove the worktree once its branch is merged:

  ```sh
  git worktree remove worktrees/<branch>
  ```

## Testing

- Prefer VM tests that exercise real behaviour over unit tests. Add a unit test only when it pins down specific behaviour a VM test can't reasonably cover, never to mirror the implementation.

## Pull requests

- Open the PR against the same repository as `git origin` unless you're asked to target another remote. Either way pass `--repo` explicitly, since `gh` infers a target when it's omitted.
- When authorized to publish, push atomic commits to the task branch. Keep `master` changes in reviewed PRs and avoid force-pushing shared branches.
- An authorized maintainer may merge routine changes after focused review and passing required checks on the exact PR head. Changes to auth, permissions, credentials, CI or release privileges, boot or update trust, persistent data, or network exposure require independent substantive review and approval from the approver designated by project policy. Authors must leave approval and merge to others. Recheck review and affected checks when the candidate changes.
- Write the PR title and description as a high-level overview of the overall change: what it does, why, and what it means for users and the rest of the system, not a replay of the commits. **The title and description become the commit message when the PR is squash-merged**, so they are what everyone reads in `git log` later.
- Put public-safe testing detail in PR comments. Keep private references and sensitive evidence in restricted channels, including when moving text out of a PR description.
- When a user reported the problem in a public issue or PR, credit them by GitHub username and link to it with its full URL.
- Only claim what the change has been shown to do. Report measurements as measurements, and don't say it fixes a problem unless that's been verified.
- Keep the description current as the implementation changes. When it's merged it must describe what the PR actually does, not what it originally set out to do.

## Public repository and releases

- Before pushing or publishing, review changed files and scan every outgoing commit, including its message, and any generated assets, binaries, fixtures, and logs being published. Check for credentials, recovery material, live configuration, and private infrastructure or operational details. Use placeholders and synthetic fixtures in public changes.
- Report suspected vulnerabilities privately to the maintainers. Keep sensitive evidence and reproduction details restricted until remediation and coordinated disclosure.
- For workflow changes, review triggers and trust boundaries, declare least-privilege token permissions, and pin external actions to verified full commit SHAs. Keep untrusted code away from write tokens, secrets, and publishing jobs.
- Obtain explicit repository owner approval for the exact release candidate before pushing a publishing tag or publishing release artifacts. Verify the approved artifacts' signatures and digests before publication.
