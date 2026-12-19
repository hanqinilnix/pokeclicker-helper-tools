# Glossary

**Cloud slot**: The one save slot that is shared between computers. Each computer has its own local copy of it, kept in step with the cloud copy.

**Local slot**: Any save slot that is not the cloud slot. It lives on one computer only and is never uploaded.

**Cloud copy**: The cloud slot's data as last uploaded, held by the storage backend.

**History**: The uploads from the past week. Any of them can be restored, so a bad overwrite can be undone.

**Upload**: Replacing the cloud copy with this computer's cloud slot. The old cloud copy stays in the history.

**Download**: Replacing this computer's cloud slot with the cloud copy.

**Sync**: An upload or a download. Straight after one, this computer's cloud slot and the cloud copy match.

**Stale upload**: An upload from a computer that has not synced since the other computer uploaded. A manual one needs a warning before it goes ahead.

**Both changed**: The cloud copy was replaced and this computer's cloud slot was played since this computer's last sync. Neither copy contains the other's progress.

**Safety copy**: The cloud slot as it was just before the last download, kept on that computer so the download can be undone.

**Restore**: Putting an older upload from the history into this computer's cloud slot. The cloud copy does not change until the next upload.
