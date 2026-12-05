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

## Commands

Run `pnpm run check:affected` while iterating and `pnpm run check` before
pushing. The root package.json scripts list the individual checks.

## Conventions

These settle choices that the skills in `.agents/skills/` leave open.

- Import types in separate top-level `import type` statements.
- Use named exports. Only `*.config.*` files may default-export.
- Prefer `type` to `interface`, unless declaration merging is the point.
- Keep `readonly` on object fields where the code already uses it.
- Avoid `!` non-null assertions in `src/` and `test/`. Narrow instead.
- Each package declares its name in `src/configs/package.ts` as a literal,
  `export const name = "<package-name>"`. Other source reads it from there.
- Tagged errors and services use the literal tag `<package-name>/<ClassName>`.
  `pnpm run lint --fix` writes it.
- Give every lint suppression a reason on the same comment, after `--`.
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

The packages use Effect v4. Read the installed sources and types in the
package's own `node_modules/effect/` instead of relying on memory of Effect v3
or earlier v4 betas.

Lint fails on Effect correctness and anti-pattern rules, including use of
unstable APIs. To adopt an unstable module, add it to `allowedUnstableApis` in
[tsconfig.effect.json](tsconfig.effect.json). The language service keeps
`diagnostics` off, because lint reports the same rules.
