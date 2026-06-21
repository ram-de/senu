# senu — Project Instructions

## Contribution Workflow — PR-and-merge only

All changes to this repo go through a pull request. **Never commit code directly
to `main`.**

### Always Do

- **Branch first.** Before making any change, create a feature branch off the
  latest `main`:
  ```bash
  git checkout main && git pull
  git checkout -b <type>/<short-description>   # e.g. feat/add-x, fix/y, docs/z
  ```
- **Commit to the feature branch**, push it, and open a PR:
  ```bash
  git push -u origin HEAD
  gh pr create --fill --base main
  ```
- **Merge via the PR**, not a local fast-forward:
  ```bash
  gh pr merge --squash --delete-branch
  ```
- Only merge after CI / review passes (once configured). Get review or an
  explicit go-ahead before merging.

### Never Do

- NEVER `git commit` or `git push` directly on `main`.
- NEVER bypass the PR (no local merge of a branch into `main` followed by a
  push).
- NEVER force-push `main`.

### Why

A PR-and-merge flow keeps `main` always-shippable, gives every change a review
surface and a revertible boundary, and makes history readable. The cost of a
branch + PR is seconds; the cost of a bad direct commit to `main` is a forced
recovery.

> Branch-protection note: if this repo doesn't yet have a GitHub branch
> protection rule / ruleset requiring PRs on `main`, ask the maintainer to add
> one so the convention above is enforced by the server, not just by agents.

## Skills

See [AGENTS.md](AGENTS.md) for skill setup (project-local skills + the global
gstack install).
