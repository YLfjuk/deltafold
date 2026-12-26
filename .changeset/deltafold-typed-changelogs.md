---
"deltafold": patch
---

Accept `definitions` in `Changelog.make` and `Changelog.section` to type section selectors, plugins, and annotations, and add the `missingMetadata` option for versions without an annotation. Options shared between changelogs with different metadata types now need `satisfies Changelog.Options<unknown>` instead of a type annotation.
