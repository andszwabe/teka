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
2. Import sessions live in `<vault>/imports/`, so in a vault that Drive syncs, **the camera originals are uploaded too**.
   The owner accepted that cost (D-95): the originals are the only copy, so they belong in what gets backed up. The earlier
   conclusion here, that sessions must live outside the mirrored tree, is superseded.
3. Symlinks are *not* a hiding mechanism for cloud clients. A symlink inside the vault is invisible to Drive — which is
   sometimes exactly what we want — but that behaviour is platform- and client-specific and must be verified before it is
   relied upon, never assumed. **Never design a data-safety or storage property that depends on symlinks.**

## Layouts that remain valid

- **The default, and what the app does (D-95):** sessions live in `<vault>/imports/`, one subfolder per import with `raw/`
  and `edited/`, beside the year folders. They sync with the vault; the scanner never indexes them as archive content.
- **History (D-63):** an inside path was first allowed as the user's choice, with a warning and no refusal, while the default
  was a folder beside the vault (`imports-<vault-name>`). D-95 made inside the default, so inside needs no warning.
- **Valid only on clients with folder-level selective sync** (Insync, Dropbox, OneDrive "choose folders"): vault root may hold
  `/archive` and `/imports` side by side, syncing only `/archive`. Verify per client before offering it — with Drive for
  desktop it is a trap. Not needed: the vault root itself holds the archive (no `/archive` wrapper).
- **Invalid:** relying on symlinks, hidden files, `.nosync` markers or extension filters to keep a large folder off the cloud.

## Rule for the app

The default session root is `<vault>/imports/`, synced or not. D-95 keeps a warning only for a root moved out to some other
cloud-synced folder. As of 2026-12-29 the code has no such warning, for an inside or an outside root.
