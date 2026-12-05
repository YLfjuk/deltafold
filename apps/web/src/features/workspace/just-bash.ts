import { Effect, Layer } from "effect";
import { Bash, defineCommand, InMemoryFs } from "just-bash";

import { WorkspaceError, WorkspaceRuntime } from "./runtime";
import type { Files, Terminal } from "./runtime";

/** The working directory of every command, and the root of the workspace files. */
export const workspaceRoot = "/workspace";

/**
 * Normalizes a workspace-relative path and rejects empty or escaping segments.
 */
export function normalizeWorkspacePath(raw: string): string | undefined {
	const cleaned = raw.trim().replaceAll("\\", "/").replace(/^\/+/, "").replace(/\/+$/, "");

	if (cleaned === "") return undefined;

	const segments = cleaned.split("/");

	if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
		return undefined;
	}

	return segments.join("/");
}

function parentDirectoryOf(path: string): string | undefined {
	const slash = path.lastIndexOf("/");
	return slash === -1 ? undefined : path.slice(0, slash);
}

/** Keeps an accidental command from freezing the tab, along with its interrupt and reset. */
const executionLimits = {
	maxCommandCount: 10_000,
	maxLoopIterations: 10_000,
	maxExecutionTimeMs: 10_000,
	maxOutputSize: 1024 * 1024,
	maxInputBytes: 8 * 1024 * 1024,
	maxLiveBytes: 32 * 1024 * 1024,
	maxStringLength: 4 * 1024 * 1024,
};

const maxWorkspaceBytes = 16 * 1024 * 1024;

/**
 * Runs commands in the browser with just-bash over an in-memory file system. Nothing leaves
 * the page.
 */
export function justBashRuntime(initialFiles: Files): Layer.Layer<WorkspaceRuntime> {
	return Layer.sync(WorkspaceRuntime, () => {
		const fs = new InMemoryFs(
			Object.fromEntries(
				[...initialFiles].map(([path, content]) => [`${workspaceRoot}/${path}`, content]),
			),
			{ maxTotalBytes: maxWorkspaceBytes },
		);
		// The terminal of the running command line, for commands that prompt.
		let terminal: Terminal | undefined;

		const confirm = defineCommand("confirm", async (args, ctx) => {
			if (terminal === undefined) {
				return { stdout: "", stderr: "confirm: no terminal\n", exitCode: 2 };
			}

			const ask = terminal.write(`${args.join(" ")} (y/N) `).pipe(
				Effect.andThen(terminal.readLine),
				Effect.map((answer) => /^y(es)?$/i.test(answer.trim())),
			);
			const accepted = await Effect.runPromise(ask, { signal: ctx.signal });
			return { stdout: "", stderr: "", exitCode: accepted ? 0 : 1 };
		});

		const bash = new Bash({
			fs,
			cwd: workspaceRoot,
			customCommands: [confirm],
			executionLimits,
		});

		const files = Effect.tryPromise({
			try: async () => {
				const prefix = `${workspaceRoot}/`;
				const entries = new Map<string, string>();

				for (const path of fs.getAllPaths()) {
					if (!path.startsWith(prefix)) continue;

					// Links and folders are not workspace files. `lstat` keeps a dangling link
					// from failing the whole listing.
					const stat = await fs.lstat(path);

					if (stat.isFile)
						entries.set(path.slice(prefix.length), await fs.readFile(path));
				}

				return new Map([...entries].toSorted(([a], [b]) => a.localeCompare(b)));
			},
			catch: (cause) =>
				new WorkspaceError({ message: "Could not read the workspace.", cause }),
		});

		const resolveTarget = (
			raw: string,
			action: string,
		): Effect.Effect<string, WorkspaceError> => {
			const normalized = normalizeWorkspacePath(raw);

			if (normalized === undefined) {
				return Effect.fail(new WorkspaceError({ message: `Invalid path to ${action}.` }));
			}

			return Effect.succeed(`${workspaceRoot}/${normalized}`);
		};

		const relative = (target: string) => target.slice(workspaceRoot.length + 1);

		/** Fails when a file sits where the target's folders would go. */
		const checkParents = (target: string) =>
			Effect.promise(async () => {
				for (
					let parent = parentDirectoryOf(target);
					parent !== undefined && parent !== workspaceRoot;
					parent = parentDirectoryOf(parent)
				) {
					if ((await fs.exists(parent)) && !(await fs.lstat(parent)).isDirectory) {
						return relative(parent);
					}
				}

				return undefined;
			}).pipe(
				Effect.flatMap((file) =>
					file === undefined
						? Effect.void
						: Effect.fail(
								new WorkspaceError({
									message: `${file} is a file, not a folder.`,
								}),
							),
				),
			);

		return WorkspaceRuntime.of({
			files,
			writeFile: (path, content) =>
				resolveTarget(path, "write").pipe(
					Effect.tap((target) =>
						Effect.promise(
							async () =>
								(await fs.exists(target)) && (await fs.lstat(target)).isDirectory,
						).pipe(
							Effect.flatMap((isFolder) =>
								isFolder
									? Effect.fail(
											new WorkspaceError({
												message: `${relative(target)} is a folder.`,
											}),
										)
									: Effect.void,
							),
						),
					),
					Effect.tap(checkParents),
					Effect.flatMap((target) =>
						Effect.tryPromise({
							try: async () => {
								const parent = parentDirectoryOf(target);

								if (parent !== undefined && parent !== workspaceRoot) {
									await fs.mkdir(parent, { recursive: true });
								}

								await fs.writeFile(target, content);
							},
							catch: (cause) =>
								new WorkspaceError({ message: `Could not write ${path}.`, cause }),
						}),
					),
				),
			renamePath: (from, to) =>
				Effect.all([resolveTarget(from, "rename"), resolveTarget(to, "rename")]).pipe(
					// Renames never replace a file or folder, including ones a filter hides.
					Effect.tap(([, target]) =>
						Effect.promise(() => fs.exists(target)).pipe(
							Effect.flatMap((exists) =>
								exists
									? Effect.fail(
											new WorkspaceError({
												message: `${relative(target)} already exists.`,
											}),
										)
									: Effect.void,
							),
						),
					),
					Effect.tap(([, target]) => checkParents(target)),
					Effect.flatMap(([source, target]) =>
						Effect.tryPromise({
							try: async () => {
								const parent = parentDirectoryOf(target);

								if (parent !== undefined && parent !== workspaceRoot) {
									await fs.mkdir(parent, { recursive: true });
								}

								await fs.mv(source, target);
							},
							catch: (cause) =>
								new WorkspaceError({
									message: `Could not rename ${from} to ${to}.`,
									cause,
								}),
						}),
					),
				),
			removePath: (path) =>
				resolveTarget(path, "remove").pipe(
					Effect.flatMap((target) =>
						Effect.tryPromise({
							try: () => fs.rm(target, { recursive: true, force: true }),
							catch: (cause) =>
								new WorkspaceError({
									message: `Could not remove ${path}.`,
									cause,
								}),
						}),
					),
				),
			run: (command, current) =>
				Effect.acquireUseRelease(
					Effect.sync(() => {
						terminal = current;
					}),
					() =>
						Effect.tryPromise({
							try: (signal) => bash.exec(command, { signal }),
							catch: (cause) =>
								new WorkspaceError({ message: "The command failed.", cause }),
						}).pipe(
							Effect.tap((result) => current.write(toTerminalText(result.stdout))),
							Effect.tap((result) => current.write(toTerminalText(result.stderr))),
							Effect.map((result) => result.exitCode),
						),
					() =>
						Effect.sync(() => {
							terminal = undefined;
						}),
				),
		});
	});
}

/** Terminals move to the next line only on CRLF. */
function toTerminalText(output: string): string {
	return output.replaceAll("\n", "\r\n");
}
