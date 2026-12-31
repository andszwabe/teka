# 68 — The check pass: keeping derived state current

The owner's rule, verbatim: *"the whole app should work exactly like websites work — every time we click inside something,
change a window, change view, or manually do an action that changes something, then the app should run a check pass and
change anything that has to be changed."* And on cover selection: *"it should not be time based."*

Both are about one thing: **no derived value the user can see may be stale.** This document is how that is achieved without
rechecking 20 000 files on every click.

> **Implementation status:** *partially implemented.* `CheckPass` (`src/core/checkpass/index.ts`) provides dirty-mark
> coalescing and mutation-epoch self-write suppression for `ArchiveService` mutations. However, navigation / view changes
> do not run a per-view fingerprint check pass. Filesystem watcher events (`notifyExternalChange`) mark `'archive'`
> dirty and read only the reported paths. The whole vault is read on open, on manual rescan, on the first report after
> watching begins, when a report names no paths, when more than 200 paths are waiting, when these and the incomplete
> files exceed 2,000, when an indexed file is gone from its path or may have moved to a reported one, while a folder
> cannot be read, and after any scan error. After a path-scoped update, one full scan follows after 30 s without
> reports, or after 5 min at the latest; it is put off while a save runs. No sweep on window focus exists yet. In the renderer, external-change notifications that arrive during the
> `import` stage are queued and replayed on return.

---

## 1. The invariant, restated implementably

> **After any interaction, nothing currently visible may be stale. Everything else converges, and its state is visible.**

The naive reading — recheck everything on every click — fails on its own terms: a click does not change filesystem truth, so
the pass is almost entirely no-op I/O, it stalls the interaction it was meant to protect on a slow or network drive, and its
cost grows with the archive forever.

## 2. Three strategies, assigned per value

From the literature on derived values in persistent object graphs (*IceDust*, ECOOP 2016 — calculate-on-read,
calculate-on-write, calculate-eventually), and reinforced by the React rule that derived values are computed during render
rather than stored and synced:

| derived value | strategy | why |
|---|---|---|
| **cover shot of an artwork** | **on write** | tiny fan-in (one artwork's shots), trivial rule, read by every grid; reorder is a write, so recompute then, store in the index, and emit only if it changed |
| **"does this shot need a `_web` file"** | **on read** | the truth matters exactly when the shot is viewed or an export is prepared; an existence check plus size/mtime against the master is sub-millisecond |
| **counts, filters, grid queries** | **on read** | SQL aggregation over 20 000 rows is milliseconds; a stored counter is copied state that drifts. Never materialize. |
| **thumbnails** | **eventually** | decode-and-resize is too heavy for a read path and too slow to block an import; written, marked dirty, drained in the background by visibility |
| **content hashes / PDQ** | **eventually** | full-file reads needed for identity and re-linking, not for any UI decision; computed in the background and treated as *recorded advice*, never as fresh truth |

Covers and flags are the render's read model; thumbnails and hashes are background jobs feeding a cache. Nothing is computed
and then "synced" by an effect.

## 3. Where the pass runs

The mechanism is **a persistent dirty-set plus a drain queue**. Events never recompute; they mark.

| trigger | scope |
|---|---|
| navigation, view change, window switch | only what the new view renders (~50–100 rows): verify fingerprints, mark dirty, recompute those |
| any mutation (reorder, edit, import, export, delete) | mark the affected artwork/shot ids dirty; on-write values (cover) drain **before paint** |
| filesystem watcher event, Drive signal, app focus/resume | mark paths dirty; drain in the background, visible first |
| app start, drive mount or reconnect | the only full pass: a reconciliation sweep |

One scheduler drains, with immediate priority for on-write and visible items and idle priority for the rest. It **coalesces**
within a frame, so a batch reorder is one pass, and it **prunes change**: a recomputed value equal to the stored one emits
nothing and stops propagation.

## 4. Correctness when the filesystem lies

The watcher is a latency hint, never a truth source — it drops events, hits open-file limits (the watcher already reports
that as a reason), and Drive re-syncs rewrite whole trees.

- Before trusting a cached derivation, compare the cheap fingerprint recorded when it was derived — **size + mtime**.
  Match: trust. Mismatch: mark dirty, recompute. Escalate to a content hash only when suspicion persists.
- Path-keyed caches break when Finder renames or Drive moves things, so the index keys files by **semantic position**
  (artwork → shot → role) with path and fingerprint as locators co-located with it; a vanished path re-links by hash match.
- Mass re-syncs re-touch the whole tree and flood the dirty-set: coalescing plus a rate limiter turn the flood into one pass.
- Completeness comes from the scheduled sweeps at start, mount and focus — **never from the watcher alone**.

## 5. Failure modes, ranked

1. **Silent divergence** — an outside edit that preserves size and mtime leaves a stale derivation trusted indefinitely.
   Invisible, therefore worst; hashes must re-verify eventually, visible items first.
2. **Identity breakage** — sync conflicts and renames mis-attribute shots or duplicate folders; the cover rule then runs on
   wrong data.
3. **Crash between file write and index commit** — split state; needs staged writes (temp → commit → rename) and journal
   replay at start.
4. **Slow-drive starvation** — the "eventually" window widens from seconds to hours; the UI must show a status, not fake
   freshness.
5. **Dirty-set storms** after a mass re-sync — the first drain janks.

## 6. What to measure

| metric | target |
|---|---|
| reorder → cover correct | < 100 ms, no dropped frame |
| navigation check pass | < 10 ms warm, zero disk I/O on cached fingerprints |
| visible thumbnails after import | rendered set within ~2 s; full 20 000 drained in ≤ 15 min locally |
| hash drain | never competes with interaction; paused while UI work is pending |
| sweep discrepancies | trending to zero; each miss retunes a trigger |
| counts and grid queries | < 10 ms at 20 000 rows |

## 7. The one correction to the rule

The owner is right about the invariant and wrong about one mechanism. Banning **all** time-based behaviour removes the only
defence against silent watcher drops. The split that keeps his rule intact:

- **UI correctness is purely event-scheduled.** Nothing on a timer decides what he sees.
- **Completeness may be time-scheduled**, off-screen, and must be visible as a status line.

He keeps what he asked for — nothing visible is ever stale — and the app stays fast at 20 000 files and honest when the
filesystem lies.

---

The strategy assignment, trigger table and failure ranking were reviewed against `IceDust` (ECOOP 2016) and the React
derived-state rule. Target
architecture (partially implemented — see status note above).
