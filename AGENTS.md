# Agent guide

Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks, changesets, and the
pull request process. This file adds what agents need on top of it.

## Public repository hygiene

- Keep tracked files focused on public project requirements and implementation.
- Never commit private conversation/thread links, session/project identifiers,
  absolute machine paths, personal email addresses, credentials, or local
  orchestration instructions. Use repository-relative paths.
- Keep private coordination in tool messages or ignored local files.
- Use the repository owner's GitHub noreply address for author and committer
  metadata. Do not fall back to a personal email from global Git configuration.
- Before pushing, inspect staged files and commit metadata for privacy leaks.
- Requirements and decisions live in notes/, and reference images in
  notes/assets/.

## Project map

| Path                  | Contents                                                                        |
| --------------------- | ------------------------------------------------------------------------------- |
| `packages/deltafold`  | `deltafold`: version histories, migration resolution and execution, changelogs. |
| `packages/release`    | `@deltafold/release`: release planning for packages modeled with deltafold.     |
| `packages/typescript` | `@deltafold/typescript` (private): handlers that edit TS, JS, and JSON files.   |
| `packages/cli`        | `@deltafold/cli` (private): the `deltafold` command line.                       |
| `tools/api-reference` | Generates API reference pages for the website from package entry points.        |
| `apps/web`            | The website: docs, landing page, blog, changelog, and playground.               |
| `notes/`              | Requirements, decisions, and design notes.                                      |
| `.agents/skills/`     | Project agent skills. Load the matching skill before writing code or prose.     |

## Commands

| Command                   | Use                                                    |
| ------------------------- | ------------------------------------------------------ |
| `pnpm run check`          | Everything CI runs. Run it before pushing.             |
| `pnpm run check:affected` | Faster check while iterating. See below.               |
| `pnpm run format`         | Rewrites files to fix formatting.                      |
| `pnpm run format:check`   | Format check only.                                     |
| `pnpm run lint`           | Oxlint with the Effect rules, through `effect-tsgo`.   |
| `pnpm run typecheck`      | `tsc` in every package.                                |
| `pnpm run build`          | Builds every package.                                  |
| `pnpm run test`           | Runs every package's tests.                            |
| `pnpm run changeset`      | Adds a changeset for a consumer-facing package change. |

`pnpm run check:affected` runs format and lint on the whole workspace, then
typecheck, build, and test only for packages changed since the merge base with
`origin/main` (or `main`) and their dependents. It counts committed, staged,
unstaged, and untracked changes. It falls back to the full check when a shared
root file changes (such as `package.json`, `pnpm-lock.yaml`, `turbo.json`,
`vite.config.ts`, a root `tsconfig*.json`, or `@types/`), or when Git cannot
find a merge base. Set `TURBO_SCM_BASE` to compare against another ref. Run the
full `pnpm run check` before pushing.

Website development: `pnpm exec turbo run dev --filter @deltafold/web`.

## Conventions

These settle choices that the skills in `.agents/skills/` leave open.

- Import types in separate top-level `import type` statements.
- Use named exports. Only `*.config.*` files may default-export.
- Prefer `type` to `interface`, unless declaration merging is the point.
- Keep `readonly` on object fields where the code already uses it.
- Avoid `!` non-null assertions in `src/` and `test/`. Narrow instead.
- Each package declares its name in `src/configs/package.ts` as a literal,
  `export const name = "<package-name>"`.
- Error `_tag` values have the form `<package-name>/<ErrorName>`, built from
  that constant.
- Files under `src/configs/` drop the `.config.` suffix.
- Ambient types shared by packages live in the root `@types/` directory.
- Give a multi-file feature or foundation directory a curated `index.ts`.
  Import siblings directly, not through the barrel.
- Publishable packages have a `README.md` and pack with strict `publint` and
  `attw`.
- `@since` tags: on a package's first release, tag top-level exports only.
  Later additions to a published API get member- or overload-level tags. New
  APIs use `@since @next`, which is replaced with the version after
  `pnpm run version` and before publishing.

## Effect

The packages use Effect v4. Read the installed sources and types under
`node_modules/effect/` (and `node_modules/@effect/*`) instead of relying on
memory of Effect v3 or earlier v4 betas.

Lint fails on Effect correctness and anti-pattern rules, including use of
unstable APIs. To adopt an unstable module, add it to `allowedUnstableApis` in
[tsconfig.effect.json](tsconfig.effect.json). The language service keeps
`diagnostics` off, because lint reports the same rules.
