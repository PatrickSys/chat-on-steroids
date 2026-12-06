# Task: are those worktree commits actually valuable?

Read-only investigation on this machine (DESKTOP-21CDI19). Do not delete, move, commit or push anything.

## A. ChatOS worktrees (22 of them, under C:\wt\chatos-* and C:\Users\bitaz\Workspine-Evals\chatos-*)
Each holds 2-10 commits that exist on no remote branch. The owner believes 4 open upstream PRs already
carry whatever mattered (PRs 1613, 1615, 1619 and the four-PR batch from 2026-10-19).

For every worktree commit, determine whether its patch already exists somewhere reachable:
1. `git -C <worktree> rev-list <base>..HEAD` to list candidates.
2. For each commit compute `git patch-id` and compare against patch-ids of all commits in
   `origin/*` branches and `refs/remotes/origin/pr/*` if present (git fetch is allowed, nothing else).
3. Classify each commit: DUPLICATE (patch already upstream), SUPERSEDED (same file/area, different patch,
   higher commit exists upstream), UNIQUE (no equivalent found).

Output a table: worktree | commit | subject | classification | note.
Then a per-worktree verdict: SAFE_TO_DROP (all DUPLICATE) | RESCUE_FIRST (any UNIQUE) and the exact
commits that would be lost.

## B. IdeaSpine dirty worktrees
1. C:\wt\ideaspine-hermes-knowledge-verified-backup (334 uncommitted entries)
2. C:\Users\bitaz\Repos\_tmp-ideaspine-handoff-20260903-1701 (2,044 uncommitted entries)

For each: give counts by category (tracked-modified / untracked / ignored), total size, the 10 largest
paths, and whether the content looks like generated artifacts (node_modules, dist, logs, .private dumps)
versus authored work (docs, source, decision records). Verdict: RESCUE_AS_BRANCH | ARCHIVE_AS_ARCHIVE |
DISCARD, with the reason.

## Rules
- Read-only. No writes outside this report.
- Report uncertainty explicitly; do not invent a commit equivalence.
- Write the report to C:\Users\bitaz\Documents\worktree-verdict-2026-10-20.md
