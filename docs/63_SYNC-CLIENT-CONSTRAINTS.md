# Sync-client constraints that shape where import sessions live

**Measured 2026-11-28.** These are not preferences; they are limits of the software the artist already uses. Any layout that
ignores them will either upload hundreds of gigabytes of RAW files or break silently.

## Google Drive for desktop (the artist's client)

| Question | Verified answer | Source |
|---|---|---|
| Can it sync only *some* folders of My Drive? | **No folder picker.** My Drive is either **Stream** (files on demand) or **Mirror** (everything local). | Google Drive Help — *Customize Drive for desktop settings* (Stream/Mirror only) |
| Can it exclude a subfolder inside a synced folder? | **No.** "Everything from a stated folder inward will always be synced." Open feature request on Google's developer forum. | discuss.google.dev thread "Ability to exclude specific subfolders from Google Drive for Desktop sync"; Google Drive Community thread 13418864 |
| Can it ignore file types? | Yes — by extension, **globally**, not per folder. Useless for us: ignoring `.CR3` would ignore RAWs everywhere while multi-hundred-MB TIFFs still upload. | same |
| What does it do with **symlinks**? | **Ignores them.** They are not followed and not uploaded; cache clearing does not change this. | Drive for desktop troubleshooting reports; Google Drive Community thread 153768840 |

**Consequences**

1. The earlier plan — a vault root holding `/imports` and year folders, with the artist told to "sync only the year folders" —
   **cannot work with Drive for desktop.** Whatever lives under the mirrored folder is uploaded, always.
2. Import sessions therefore must live **outside** the mirrored tree, on local disk, with the app remembering their paths.
   The vault stays a pure archive; the artist's Drive never sees a RAW.
3. Symlinks are *not* a hiding mechanism for cloud clients. A symlink inside the vault is invisible to Drive — which is
   sometimes exactly what we want — but that behaviour is platform- and client-specific and must be verified before it is
   relied upon, never assumed. **Never design a data-safety or storage property that depends on symlinks.**

## Layouts that remain valid

- **Recommended default (client-agnostic):** vault = archive only; sessions live at a chosen path outside the synced folder
  (`imports-<vault-name>/YY-MM-DD_<name>/{raw,work,work/processed}`). Works with Drive, Insync, Dropbox, OneDrive, iCloud,
  and with no sync client at all.
- **Also valid, user's choice (D-63):** the session root may live *inside* the vault tree — the app warns, but does not
  refuse. The root is configurable, movable by the app, and recoverable: if the stored path is gone, TEKA searches for the
  distinctive folder name `imports-<vault-name>` and the session identity inside it instead of failing.
- **Valid only on clients with folder-level selective sync** (Insync, Dropbox, OneDrive "choose folders"): vault root may hold
  `/archive` and `/imports` side by side, syncing only `/archive`. Verify per client before offering it — with Drive for
  desktop it is a trap. Not needed: the vault root itself holds the archive (no `/archive` wrapper).
- **Invalid:** relying on symlinks, hidden files, `.nosync` markers or extension filters to keep a large folder off the cloud.

## Rule for the app

At session creation, detect the chosen session path's relationship to any synced root (Drive mount points included) and warn
before writing a single file if the session would be uploaded. The default must be outside the synced tree.
