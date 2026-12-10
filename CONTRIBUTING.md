# Working on veeria

Every change to veeria belongs to a ticket. Tickets live in [`docs/tickets/`](docs/tickets/README.md),
one Markdown file per ticket, versioned with the code they describe. The index
(`docs/tickets/README.md`) is generated from those files, so it never drifts.

This file is the workflow every contributor follows, people and Claude build threads alike.

## 1. Tickets

- **ID**: `VEE-NNN`, three digits, never reused. Take the next free number with
  `node scripts/tickets.mjs next`.
- **File**: `docs/tickets/VEE-NNN-short-slug.md`, created from
  [`docs/tickets/_TEMPLATE.md`](docs/tickets/_TEMPLATE.md).
- **Front matter** (machine-read by `scripts/tickets.mjs`):
  `id`, `title`, `status`, `area`, `priority`, `milestone`, `owner`, `branch`, `depends`.
- **Body**: Why, Scope, Out of scope, Acceptance criteria, Tasks, Notes and decisions, Log.

### Status values

| Status | Meaning |
| --- | --- |
| `todo` | Ready to pick up. Scope and acceptance criteria are written. |
| `needs-decision` | Blocked on a product call from Pranshu. The open question is in Notes. |
| `in-progress` | A `ticket/` branch exists and has commits. |
| `review` | A GitHub PR is open and waiting to merge. |
| `blocked` | Waiting on another ticket or on something outside the repo. Say what in Notes. |
| `done` | Merged to main. Every task is ticked and has its commit hash. |
| `dropped` | Not doing it. Say why in the Log. Keep the file. |

### Areas and owners

| Area | What it covers | Owner |
| --- | --- | --- |
| `ui` | `apps/desktop` (React, Monaco, Tauri shell in `src-tauri`) | desktop UI thread |
| `engine` | `crates/` (protocol, engine, Tauri plugin) and generated contracts | agent engine thread |
| `infra` | repo, tooling, CI, packaging, release, docs, naming | coordinator |
| `product` | decisions and research that unblock the others | Pranshu + coordinator |

A ticket can list two areas (`ui, engine`). The first one owns the branch; the
other contributes commits to the same branch.

### Priorities and milestones

- `P0` blocks daily use, `P1` is needed for v1, `P2` is after v1.
- `M0 Foundation`: what was built on 2026-12-09 before the tracker existed (backfilled).
- `M1 Real IDE`: veeria works as a day-to-day editor (terminal, files, search, settings, its own storage).
- `M2 Full loop`: every screen in the spec works (history, Learn, walkthrough, questions, onboarding).
- `M3 Ship`: a signed app anyone can install (bundled OpenCode, keychain, packaging, GitHub, CI, name).

## 2. Branches

One branch per ticket, cut from the latest main:

```sh
git checkout main && git pull --rebase
git checkout -b ticket/VEE-015-local-database
```

Name: `ticket/VEE-NNN-slug`, the slug matching the ticket file. Push the branch to
the shared repo as you go (`git push -u origin ticket/VEE-015-local-database`) so
every thread can see work in progress. Never commit feature work straight to main.

## 3. Commits: one per task, as many as you like

Each task in a ticket is at least one commit. More is better: small commits make
rollback, bisect and review easy, and there is no limit.

```
VEE-015 T3: write engine events to SQLite instead of events.jsonl

Why this change, in a sentence or two. What a reviewer should look at.

Co-Authored-By: ...
```

- Subject starts with the ticket ID and task number: `VEE-015 T3: ...`. A commit that
  touches no single task uses just the ID: `VEE-015: fix typo in schema doc`.
- Imperative mood, 72 characters or fewer in the subject.
- Tick the task in the ticket file in the same commit (`- [x] T3 ...`).
- `git log --grep 'VEE-015'` (or `node scripts/tickets.mjs log VEE-015`) lists
  everything for a ticket.

## 4. Pull requests on GitHub

The repo is https://github.com/Pranshu640/veeria (since 2026-12-10, VEE-036). Every
ticket ends in a real pull request.

1. Push the branch as you go: `git push -u origin ticket/VEE-015-local-database`.
2. When the tasks are done, run the checks for the areas you touched:
   - engine: `cargo test --workspace` and `cargo clippy --workspace`
   - ui: `pnpm typecheck` and `pnpm build`
3. Record commits: `node scripts/tickets.mjs log VEE-015`, paste the hashes next to
   each task, set `status: review`, add a Log line. Commit as `VEE-015: record commits`.
4. Bring the branch up to date if main moved: `git fetch && git merge origin/main`
   (a merge, so no hashes change and nothing needs a force-push).
5. Push the branch, then open the PR against `main`:
   - Push: `git push origin ticket/VEE-015-local-database`, so the record and merge
     commits are on GitHub.
   - Title: `VEE-015: veeria-owned local database`
   - Body: the template in `.github/pull_request_template.md` (ticket link, summary,
     tasks, how it was tested, follow-ups).
   - Assignee: `Pranshu640`.
   - Keep the PR green: fix CI and answer review comments on the branch. Start the
     next ticket meanwhile, branching off this one if it depends on it.
   - If review adds commits or tasks, record their hashes in the ticket again
     (step 3) and push, so the ticket is complete before Pranshu merges.
6. **Pranshu reviews and merges every PR** (decided 2026-12-10). Threads never merge
   their own or each other's PRs. Pranshu merges with **"Create a merge commit"**;
   never squash or rebase-merge, because the per-task commits are the history we keep.
7. After Pranshu merges, the thread that opened the PR updates main:
   `git checkout main && git pull --ff-only`, set the ticket's `status: done` with a
   Log line, run `node scripts/tickets.mjs index`, commit
   `VEE-015: mark done, update index`, and push. Leave the branch in place; it is
   the record.

   If that push is rejected because main moved, your status commit is still local
   and unpushed, so it is safe to replay it on the new main:

   ```sh
   git pull --rebase origin main
   # if docs/tickets/README.md conflicts:
   node scripts/tickets.mjs index && git add docs/tickets/README.md && git rebase --continue
   node scripts/tickets.mjs index        # regenerate against the new main
   git commit -am "tickets: update index" # only if the index changed
   git push origin main
   ```

`git log --first-parent main` reads like a list of merged PRs.

### Commit author

Every commit is authored as Pranshu640 (Pranshu, 2026-12-10), so it counts on their
GitHub contribution graph once it is on main. Set this in every clone:

```sh
git config user.name Pranshu640
git config user.email 178651419+Pranshu640@users.noreply.github.com
```

All history was rewritten to this author on 2026-12-10 in a one-time force-push
that Pranshu asked for. That was the only exception: never force-push again.

**Clones from before the rewrite** have old hashes and cannot push to the rewritten
branches. The safest fix is a fresh clone. To carry over unpushed work from an
old clone without force-pushing:

```sh
git fetch --prune origin                 # remote branches now point at rewritten history
git branch backup/<branch> <branch>      # keep a copy of your local work
git log --oneline origin/<branch>@{1}..<branch>  # your commits the remote never had (origin/<branch>@{1} = its tip before the fetch)
git checkout -B <branch> origin/<branch> # start from the rewritten branch
git cherry-pick <those commits, oldest first>
git push origin <branch>
```

A branch that never reached GitHub can simply be pushed as a new branch.

## 5. Working alongside other threads

- GitHub is the only remote. The old shared folder `/mnt/project-files/claudex` is
  retired as of 2026-12-10: do not push to it. Point your clone at GitHub with
  `git remote set-url origin https://github.com/Pranshu640/veeria`.
- Only edit code your area owns. If you need a change in another area, add a task to
  the ticket for the owning thread (or open a ticket) and tell them through the coordinator.
- Ticket files are edited only on that ticket's branch, except the index, which
  anyone regenerates on main.
- New work that has no ticket gets one first. Small fixes found mid-ticket can ride on
  the current ticket as an extra task (`T8 (added)`).
- Nothing goes straight to main except the post-merge status and index update. Never
  force-push main or another thread's branch. Never rewrite pushed history.

## 6. Rollback

- Undo one task: `git revert <task commit>`.
- Undo a whole ticket: `git revert -m 1 <merge commit>`.
- Find when something broke: `git bisect` across `--first-parent` merges first, then
  inside the ticket branch.
