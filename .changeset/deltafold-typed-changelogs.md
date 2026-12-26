---
"deltafold": patch
---

Accept `definitions` in `Changelog.make` and `Changelog.section` to type section selectors, plugins, and annotations, and add the `missingMetadata` option for versions without an annotation. To share options between changelogs with different metadata types, declare them with `satisfies Changelog.Options<unknown>` instead of a type annotation.
