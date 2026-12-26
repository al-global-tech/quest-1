---
description: Use when a reviewed PR is picked to land, to check readiness and queue it. Not for fixing PRs or waiting on checks.
guide: PR hygiene, Deletion, Contributors, Questions, Summaries
---

Requires write access to the PR's base repository. Run inline, never in a subagent, and never fix, push, or wait on GitHub: hand that work to `/quest-iterate`. Release any hold you have first.

<<<<<<< HEAD
1. **Inspect**: run `quest next <pr> --json` (arg or current branch's PR) from its base repository; its `status` is the PR's `quest status`.
2. **Check landability** by its `action`:
   - `merge_candidate`: settle each `judge` question, asking the user about any their pick does not cover.
   - `ask_human`: go on only if the user's pick answers every one of its `reasons`, never for a lock, a failed security pass, or an open `## Waiting` or `AFK (unsure)` item.
   - `wait`: on `checks_pending` or `checks_unreported` the pick stands; don't wait. Otherwise stop, such as when another session holds it.
   - Else -> `/quest-review` or `/quest-iterate` as named (inline, or return to `/quest-run`), then re-run `/quest-merge`.
3. **Trivial post-review edits** (`trivial_edits`): skip re-review only when commits since the reviewed head are non-behavioral or mechanical (e.g. clean base merges, formatting, typos, docs/comments, verbatim suggestions, `quest check --fix`, or base-merge lockfile/snapshot refreshes without new dependency versions). Any change to logic, control flow, dependencies, API, state, concurrency, security, or behavioral tests still runs `/quest-review`.
4. **Queue**: run installed `quest` outside the PR checkout: `quest merge <pr> --land <40-char head SHA>` (`--squash`/`--rebase` per repo rules; `--direct` only if asked). Add `--auto` only for coordinator auto-merge picks, including their requeues. Omit it for a user pick, even when GitHub enables auto-merge. Follow refusals (`/quest-iterate` for fixes/merges; ask if unchanged/stuck). Report outcome and SHA without waiting; never close a PR to unstick it.
=======
1. **Check** the PR's action in `quest next --json`, run from its base repository:
   - `merge_candidate`: settle each `judge` question, asking about any the user's pick does not cover.
   - `ask_human`: go on only if the pick answers every reason, never for a review lock, a failed security pass, or an open `## Waiting` or `AFK (unsure)` item.
   - `wait`: go on for `checks_pending` or `checks_unreported`; otherwise stop.
   - Anything else goes to `/quest-review` or `/quest-iterate`, then back here.
2. **Queue** with an installed `quest` outside the PR checkout: `quest merge <pr> --land <40-char head SHA>` (`--squash` or `--rebase` per the repository's rules). Add `--auto` only for coordinator auto-merge picks and their requeues, and `--direct` only if asked. Follow refusals, report the outcome and SHA without waiting, and never close a PR to unstick it.
>>>>>>> origin/main

Ask for a pick with Questions' pick prompt.
