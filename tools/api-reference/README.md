# @deltafold/api-reference

Generates API reference pages in MDX for the workspace packages, ready for a Fumadocs
content directory. The pages are build output and are not committed.

Each package's entry points come from `package.json#exports`. The tool reads the source
behind the `@deltafold/dev.src` condition and skips `./package.json`. Packages and
subpaths added later are picked up without configuration.

TypeDoc reads the exports and doc comments. TypeScript 6 emits the declarations shown in
each code block, because TypeDoc needs the TypeScript compiler API, which TypeScript 7
does not ship. This package depends on TypeScript 6 directly; the rest of the workspace
stays on the catalog version.

## Command line

```sh
pnpm --filter @deltafold/api-reference run generate --out <dir> [--package <name>]...
```

A relative `--out` resolves against `tools/api-reference`. Without `--package`, every
package in `packages/` with public entry points is generated.

## Programmatic API

```ts
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { Effect } from "effect";

import { generate, layer } from "@deltafold/api-reference";

await generate({ root: workspaceRoot, out: "content/docs/api" }).pipe(
	Effect.provide([NodeFileSystem.layer, NodePath.layer, layer]),
	Effect.runPromise,
);
```

`pages` renders without writing, and `discover` lists the packages it would generate.

## Output

```
<out>/
  meta.json                  lists the package directories
  deltafold/
    meta.json                orders the entry point pages
    index.mdx                deltafold
    changelog.mdx            deltafold/changelog
  deltafold-release/
    index.mdx                @deltafold/release
    ...
```

Generating a package replaces its directory. The top-level `meta.json` is written only
when every package is generated.

Each page has a `title` (the import specifier) and a `description` in its frontmatter.
Namespaces are `##` sections and their members are `###` sections named like
`Version.make`. Each member shows its declaration, its doc comment, and its `@since`
version, including `@next` for unreleased additions. `@example` blocks are shown as
written and are not type-checked.
