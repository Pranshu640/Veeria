# Working on veeria

This file is the workflow every contributor follows, people and Claude build threads alike.

## 1. Work IDs

Each piece of work has an ID, `VEE-NNN`, used in its branch name, its commit subjects
and its pull request title. Planning notes for that work are kept outside this
repository; `docs/tickets/` is gitignored so they never get committed.

### Areas and owners

| Area | What it covers | Owner |
| --- | --- | --- |
| `ui` | `apps/desktop` (React, Monaco, Tauri shell in `src-tauri`) | desktop UI thread |
| `engine` | `crates/` (protocol, engine, Tauri plugin) and generated contracts | agent engine thread |
| `infra` | repo, tooling, CI, packaging, release, docs, naming | coordinator |

## 2. Branches

One branch per piece of work, cut from the latest main:

```sh
git checkout main && git pull --rebase
git checkout -b ticket/VEE-015-local-database
```

Name: `ticket/VEE-NNN-slug`. Push the branch to
the shared repo as you go (`git push -u origin ticket/VEE-015-local-database`) so
every thread can see work in progress. Never commit feature work straight to main.

## 3. Commits: one per task, as many as you like

Each task is at least one commit. More is better: small commits make
rollback, bisect and review easy, and there is no limit.

```
VEE-015 T3: write engine events to SQLite instead of events.jsonl

Why this change, in a sentence or two. What a reviewer should look at.

Co-Authored-By: ...
```

- Subject starts with the work ID and task number: `VEE-015 T3: ...`. A commit that
  touches no single task uses just the ID: `VEE-015: fix typo in schema doc`.
- Imperative mood, 72 characters or fewer in the subject.
- `git log --grep 'VEE-015'` lists everything for one piece of work.

## 4. Pull requests on GitHub

The repo is https://github.com/Pranshu640/veeria (since 2026-12-10, VEE-036). Every
piece of work ends in a real pull request.

1. Push the branch as you go: `git push -u origin ticket/VEE-015-local-database`.
2. When the tasks are done, run the checks for the areas you touched:
   - engine: `cargo test --workspace` and `cargo clippy --workspace`
   - ui: `pnpm typecheck` and `pnpm build`
3. Bring the branch up to date if main moved: `git fetch && git merge origin/main`
   (a merge, so no hashes change and nothing needs a force-push).
4. Push the branch, then open the PR against `main`:
   - Push: `git push origin ticket/VEE-015-local-database`, so every commit is on GitHub.
   - Title: `VEE-015: veeria-owned local database`
   - Body: the template in `.github/pull_request_template.md` (summary, tasks, how
     it was tested, follow-ups).
   - Assignee: `Pranshu640`.
   - Keep the PR green: fix CI and answer review comments on the branch. Start the
     next piece of work meanwhile, branching off this one if it depends on it.
5. **Pranshu reviews and merges every PR** (decided 2026-12-10). Threads never merge
   their own or each other's PRs. Pranshu merges with **"Create a merge commit"**;
   never squash or rebase-merge, because the per-task commits are the history we keep.
6. After Pranshu merges, `git checkout main && git pull --ff-only`. Leave the branch
   in place; it is the record.

`git log --first-parent main` reads like a list of merged PRs.

### Commit author

Every commit is authored as Pranshu640 (Pranshu, 2026-12-10), so it counts on their
GitHub contribution graph once it is on main. Set this in every clone:

```sh
git config user.name Pranshu640
git config user.email 178651419+Pranshu640@users.noreply.github.com
```

All history was rewritten to this author on 2026-12-10 in a one-time force-push
that Pranshu asked for, and once more the same day to take planning notes out of
history, also at Pranshu's request. Those were the only exceptions: never force-push again.

**Clones from before a rewrite** have old hashes and cannot push to the rewritten
branches. The safest fix is a fresh clone. To carry over unpushed work from an
old clone without force-pushing anything on GitHub, replay only your own commits
onto the rewritten base:

```sh
git branch backup/<branch> <branch>       # keep a copy of your local work
OLD_BASE=$(git rev-parse origin/<base>)   # before fetching: the old tip your work sits on
git fetch --prune origin                  # remote branches now point at rewritten history
git rebase --empty=drop --onto origin/<base> "$OLD_BASE" <branch>
git push origin <branch>
```

`<base>` is the branch your work started from (`main`, or the branch you stacked
on). This covers both cases: a branch that was already on GitHub (use its own
name as `<base>`) and one that never was (use `main`). Do not `git merge
origin/main` into an old-history branch: git refuses unrelated histories. Commits
that already exist upstream become empty and `--empty=drop` skips them.

## 5. Working alongside other threads

- GitHub is the only remote. The old shared folder `/mnt/project-files/claudex` is
  retired as of 2026-12-10: do not push to it. Point your clone at GitHub with
  `git remote set-url origin https://github.com/Pranshu640/veeria`.
- Only edit code your area owns. If you need a change in another area, add a task to
  the owning thread through the coordinator.
- Small fixes found mid-work can ride on the current branch as an extra task (`T8 (added)`).
- Nothing goes straight to main. Never
  force-push main or another thread's branch. Never rewrite pushed history.

## 6. Rollback

- Undo one task: `git revert <task commit>`.
- Undo a whole pull request: `git revert -m 1 <merge commit>`.
- Find when something broke: `git bisect` across `--first-parent` merges first, then
  inside the branch.
