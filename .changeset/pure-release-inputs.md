---
"@deltafold/release": patch
---

Register packages without file paths and omit unchanged members from the release input. Omitted members still participate in alignment and dependent releases.

For an empty history, register `initial` to set the exact first release. An unchanged package awaiting its first release has `version: undefined`.

Workspace preparation checks that an explicit predecessor module exists. Apply stops if the module changes after preparation.
