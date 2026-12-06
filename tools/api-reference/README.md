# @deltafold/api-reference

Generates API reference pages in MDX for the workspace packages, ready for a Fumadocs
content directory.

Each package's entry points come from `package.json#exports`. The tool reads the source
behind the `@deltafold/dev.src` condition and skips `./package.json`. That source must
be in the package's `tsconfig.json` or in a project it references. Packages and
subpaths added later are picked up without configuration.

TypeDoc reads the exports and doc comments. TypeScript 6 emits the declarations shown in
each code block, because TypeDoc needs the TypeScript compiler API, which TypeScript 7
does not ship. This package depends on TypeScript 6 directly; the rest of the workspace
stays on the catalog version.

## Packages

A package's id is the name of its directory: `packages/release` holds
`@deltafold/release`, whose id is `release`. Wherever a package is selected, its name
or its id works. Generation fails if two package directories share an id.

## Lifecycles

The pages for unreleased code on `main` are build output. The docs site generates them
with `workspace` into a gitignored directory, such as `apps/web/.generated/api`, and
does not commit them.

A release freezes its pages. The release generates them with `package` into
`content/snapshots/<pkg>/<version>/api` and commits them.

## Command line

```sh
pnpm --filter @deltafold/api-reference run generate workspace --out <dir> [--package <name-or-id>]...
pnpm --filter @deltafold/api-reference run generate package <name-or-id> --out <dir>
```

`workspace` writes each package to `<dir>/<id>/` and writes no `meta.json` at the top of
`<dir>`. Without `--package`, it generates every package in `packages/` with public entry
points and removes everything else in `<dir>`, including a hand-written `meta.json`, so
`<dir>` should be a directory that only this tool writes to. With `--package`, it
replaces only the selected packages' directories.

`package` writes one package straight into `<dir>` and removes everything else in it.

Both leave files whose contents have not changed untouched, so a file watcher only sees
the pages that changed. Stale files are removed after the pages are written. An empty
`--out` is an error, and so is a symbolic link or junction inside `<dir>`, because
following it would write or remove files elsewhere.

A relative `--out` resolves against the working directory. The `pnpm --filter` commands
above run in `tools/api-reference`; the `api-reference` bin runs wherever it is called.

## Programmatic API

```ts
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { Effect, Layer } from "effect";

import { generatePackage, generateWorkspace, layer } from "@deltafold/api-reference";

const services = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer, layer);

await generateWorkspace({ root: workspaceRoot, out: ".generated/api" }).pipe(
	Effect.provide(services),
	Effect.runPromise,
);

await generatePackage({
	root: workspaceRoot,
	package: "release",
	out: "content/snapshots/release/0.1.0/api",
}).pipe(Effect.provide(services), Effect.runPromise);
```

Relative `root` and `out` paths resolve against the working directory.
`generateWorkspace` takes a `packages` option with names or ids, like `--package`.

Both return the packages they generated, `written` and `removed`. `written` lists the
files whose contents changed and `removed` lists the stale files and directories, as
paths relative to `out`. A `title` option replaces the `meta.json` title. `pages`
renders one package without writing it, and `discover` lists the packages the
workspace would generate.

## Output

```
<dir>/                       workspace
  deltafold/
    meta.json
    index.mdx                deltafold
    changelog.mdx            deltafold/changelog
    ...
  release/
    ...

<dir>/                       package
  meta.json
  index.mdx                  @deltafold/release
  changelog.mdx              @deltafold/release/changelog
```

A package with several entry points gets a `meta.json` that lists its pages with `index`
first and opens by default:

```json
{ "title": "API Reference", "defaultOpen": true, "pages": ["index", "changelog"] }
```

A package with one entry point gets a single `index.mdx` and a `meta.json` without
`pages`, so the folder links straight to that page:

```json
{ "title": "API Reference" }
```

Each page has a `title` (the full import specifier) and a `description` in its
frontmatter. The description is the summary of the entry point's
`@packageDocumentation` comment, or else the package description for the root entry
point. Namespaces are `##` sections and their members are `###` sections named
like `Version.make`. Each member shows its declaration, its doc comment, and its
`@since` version, including `@next` for unreleased additions. `@example` blocks are
shown as written and are not type-checked. A type alias read off a value, such as
`type Reason = typeof Reason.Type`, shows the type it resolves to.
