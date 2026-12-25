# Contributing to deltafold

deltafold is in early development. The [requirements](notes/requirements.md)
and [decisions](notes/decisions.md) describe what the library must do and why.
Open an issue before starting a large change, so the design can be discussed
first.

## Requirements

- Node.js: a version in the `engines.node` range of the root
  [package.json](package.json). [.node-version](.node-version) selects the
  default.
- pnpm: the version in the `packageManager` field of the root package.json. On
  Windows, an older global pnpm may fail to switch to it automatically. Install
  that version, or run it with `npx pnpm@<version>`.

## Setup

```sh
pnpm install
```

### Website development

Run `pnpm exec turbo run dev --filter @deltafold/web` and open the URL that Portless prints.
The dev server needs Node.js 24 or later, because Portless does. Builds and tests
also run on Node.js 22. The primary checkout uses `deltafold.localhost`. In a
linked Git worktree, Portless prefixes the hostname with the last segment of the branch name.
Use distinct final segments for concurrent worktrees, or set `PORTLESS_PREFIX`
to choose a different prefix.

Varlock validates the website configuration in
[`apps/web/.env.schema`](apps/web/.env.schema). The dev server picks up
`PORTLESS_URL` automatically, and Vercel deployments use their own URL. Set
`VITE_SITE_URL` to override the origin used in canonical links and feeds. Keep
local overrides in
`apps/web/.env.local`. Turbo caches the TypeScript declarations that Varlock
generates before dev starts. To regenerate them after editing the schema with
the server running, use `pnpm exec turbo run gen:env --filter @deltafold/web`.

Before dev starts, Turbo also generates the API reference of the `next` docs from
the packages' source into the gitignored `apps/web/.generated/api`. To regenerate
it after editing a package with the server running, use
`pnpm exec turbo run api --filter @deltafold/web`.

The favicon uses the development palette in Vite dev and the preview variant
when Vercel sets `VERCEL_ENV=preview`. Set `VITE_DEPLOY_ENV=preview` to check the
preview favicon in a local build.

### Agent skills

Project agent skills come from [skills.sh](https://skills.sh). Restore them with
`npx skills experimental_install`, and update them with `npx skills update -p`.

## Checks

Run `pnpm run check` before you push. It runs the format check and lint, then
typecheck, build, and test. `pnpm run format` rewrites files to fix formatting.
The `scripts` field of the root [package.json](package.json) lists the
individual checks. After updating dependencies, run `pnpm peers check`.

While you iterate, `pnpm run check:affected` is faster. It runs the format check
and lint on the whole workspace, then typechecks, builds, and tests only the
packages that changed, including uncommitted and untracked changes, and the
packages that depend on them. Turbo compares against your local `main`
branch, so keep it current, or set `TURBO_SCM_BASE=origin/main` to compare
against the remote. If Turbo cannot find that ref, use `pnpm run check`. A
change to a file listed in `globalDependencies` in [turbo.json](turbo.json), or
to `turbo.json` itself, selects every package. CI always runs the full check,
so run `pnpm run check` before you push.

`@deltafold/release` tests also compare type instantiation counts with the
baselines in [its bench](packages/release/bench/definitions.ts), and fail when a
count grows by more than 20%. The counts depend on the TypeScript version and the
types, not on timing. After an intended change, delete the arguments of the
affected `.types()` calls and run
`pnpm exec turbo run bench:types --filter @deltafold/release` to record new ones.

`pnpm run knip` lists unused files, exports, and dependencies. Neither `check`
nor CI runs it, so its findings are leads to review, not failures.
[knip.jsonc](knip.jsonc) explains each exception. Tag an export `@knipignore`
when it is used in a way Knip cannot see.

### Lint and editor setup

Lint fails on Effect correctness and anti-pattern rules, including use of
unstable Effect APIs. To adopt an unstable module, add it to
`allowedUnstableApis` in [tsconfig.effect.json](tsconfig.effect.json). The
Effect language service keeps its own `diagnostics` off, because lint reports
the same rules.

The repository's own lint rules live in
[tools/oxlint-plugin](tools/oxlint-plugin/src/index.ts).

`pnpm install` runs `effect-tsgo patch`, which adds the Effect rules to the
installed Oxlint, so editor extensions that start `vp lint --lsp` report them
too. If an existing install has no Effect diagnostics, run `pnpm run prepare`
and restart the editor. For TypeScript language service setup, see the
[Effect language service documentation](https://github.com/Effect-TS/tsgo#readme).

CI runs the same scripts on Ubuntu and Windows, and builds and tests on the
minimum and newest supported Node.js lines.

## Changesets

Add a changeset for every change that affects package consumers:

```sh
pnpm run changeset
```

Changes that only touch tooling, tests, or notes do not need one.

To release, a maintainer runs `pnpm run version` in a pull request. After the
bump and before publishing, replace `@since @next` on APIs included in that
release with their assigned package version. Preserve tags already stamped
with a version, and review the tag diff. Then freeze the docs and API reference
of each released package with
`pnpm --filter @deltafold/web run docs:snapshot <pkg> <version>`, where `<pkg>`
is the package's directory name under `packages/`. A package without TypeScript
entry points, such as the CLI, gets a docs-only snapshot.

The release workflow builds, tests, and packs every pull request as a publish
dry run. After the merge, it publishes each package version that npm does not
have yet, and creates its release tag and GitHub release.

## Branches and merging

- `main` changes only through pull requests. Direct pushes, force pushes, and
  branch deletion are blocked.
- A pull request merges only when all CI checks pass on a branch that is up to
  date with `main` and every review conversation is resolved. It also needs one
  approval from a code owner, given after the last push.
- Pull requests are squash-merged, so `main` keeps a linear history. Merged
  branches are deleted automatically.

## Pull requests

- Keep each pull request focused, and fill in the template.
- Keep repository content public-safe. Do not commit credentials, private
  conversation or session links, absolute machine paths, or personal contact
  details. Use an author email you are willing to publish, such as your GitHub
  noreply address.

## Security issues

Do not report vulnerabilities in public issues. Follow the
[security policy](SECURITY.md).

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
