# @deltafold/typescript

Effect services for the TypeScript 7.1 compiler API and the workspace files it
reads. [`@deltafold/tsmod`](https://github.com/YLfjuk/deltafold/tree/main/packages/tsmod)
builds its migration handlers on them.

The package is experimental.

## Install

```sh
pnpm add @deltafold/typescript effect
```

The package has two entry points:

- `@deltafold/typescript` exports the `TypeScript` module: the `Workspace` and
  `Compiler` services, their errors, and `TypeScript.layer`. Importing it loads
  neither Node.js modules nor the compiler.
- `@deltafold/typescript/node` exports `TypeScriptNode.layer`, which provides the
  workspace with Node's file system and the compiler. It runs the compiler as a
  child process and needs Node.js 22.19 or later.

## Open a snapshot

`workspace.open` takes the text of each file and returns a compiler snapshot. The
snapshot stays open until the current scope closes.

```ts
import { Effect } from "effect";

import { TypeScript } from "@deltafold/typescript";
import { TypeScriptNode } from "@deltafold/typescript/node";

const countStatements = Effect.gen(function* () {
	const workspace = yield* TypeScript.Workspace;
	const path = "src/index.ts";
	const text = yield* workspace.read(path);
	const { snapshot, compilerPath } = yield* workspace.open([{ path, text }]);

	return yield* Effect.promise(async () => {
		const project = await snapshot.getDefaultProjectForFile(compilerPath(path));
		const sourceFile = await project?.program.getSourceFile(compilerPath(path));

		return sourceFile?.statements.length;
	});
}).pipe(Effect.scoped);

await Effect.runPromise(
	countStatements.pipe(Effect.provide(TypeScriptNode.layer({ root: process.cwd() }))),
);
```

- The compiler process starts when the first snapshot opens and stops when the
  layer's scope closes. If it exits early, every pending and later request fails.
  Nothing restarts it.
- Pass snapshot methods the name `compilerPath` returns. TypeScript 7.1 finds no
  project for a `.jsonc` file, so the snapshot knows it under a hidden `.json`
  name. Nothing is written under that name.
- `read` keeps a leading byte order mark. `open` expects text without one.
- The Node.js compiler reads every other file from disk, and uses the given text
  only for `.jsonc` files.

### Files that no config includes

A file that no `tsconfig.json` or `jsconfig.json` includes, such as one under
`.deltafold/` in a solution workspace, opens in TypeScript's inferred project.
Imports of installed packages resolve there, but the options of nearby configs,
such as `paths` and `strict`, do not apply. Files that a config includes keep that
config's options, even when you open both kinds together.

TypeScript 7.1 [crashes](https://github.com/microsoft/TypeScript/issues/65054) when
it opens such a file and a config above it selects no files, or is composite and
leaves the file out. The Node.js compiler avoids this by opening those configs as
projects first. This loads a composite project in full, which takes time in a large
package.

## Match, resolve, lock, and write files

- `match` takes globs relative to `root` and returns sorted paths. Wildcards skip
  names that start with a dot, so write `.deltafold/**/*.ts`. It never enters
  `node_modules`. It refuses absolute patterns, patterns with a `..` segment, and
  symbolic links and junctions. When it is not allowed to list a directory, it skips one
  that a wildcard reached, and fails for one that the pattern names. Pass
  `{ complete: true }` to make it fail for both.
- `realPath` follows every link in a path and returns a path relative to `root`, or an
  absolute path when the target is outside it. Unlike `match`, it accepts links and
  paths in `node_modules`, so it can tell a linked workspace package from an installed
  one.
- `lock` holds one lock per file until the current scope closes. `write` takes no
  locks, so lock the files before you read them.
- `write` writes a temporary file for each file, checks that no original differs
  from its `expected` text, and then renames each temporary file over its
  original. It rolls nothing back.

## Use another file system or compiler

`TypeScript.layer` builds the workspace from the `FileSystem`, `Path`, and
`TypeScript.Compiler` services you provide. A test can use an in-memory file
system and a compiler that opens nothing:

```ts
import { Effect, Layer, Path } from "effect";

import { TypeScript } from "@deltafold/typescript";

const NoCompiler = Layer.succeed(TypeScript.Compiler, {
	open: () => Effect.die("The test opens no snapshot"),
});

const TestWorkspace = TypeScript.layer({ root: "/workspace" }).pipe(
	Layer.provide(Layer.mergeAll(NoCompiler, Path.layer, memoryFileSystem)), // your layer
);
```

## Errors

| Error                 | Meaning                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `ReadFailed`          | `match`, `read`, or `realPath` refused or could not read a pattern, a link, or a file.                              |
| `WriteFailed`         | Writing failed. It lists the written, failed, and pending paths. A file found changed since it was read fails here. |
| `CompilerUnavailable` | The compiler failed to start, stopped, or could not open a snapshot.                                                |
