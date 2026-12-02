import { Effect, Layer } from "effect";
import { Bash, defineCommand, InMemoryFs } from "just-bash";

import { PlaygroundError, PlaygroundRuntime } from "./runtime";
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

/**
 * Runs commands in the browser with just-bash over an in-memory file system. Nothing leaves
 * the page.
 */
export function justBashRuntime(initialFiles: Files): Layer.Layer<PlaygroundRuntime> {
	return Layer.sync(PlaygroundRuntime, () => {
		const fs = new InMemoryFs(
			Object.fromEntries(
				[...initialFiles].map(([path, content]) => [`${workspaceRoot}/${path}`, content]),
			),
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
		});

		const files = Effect.tryPromise({
			try: async () => {
				const prefix = `${workspaceRoot}/`;
				const entries = new Map<string, string>();
				for (const path of fs.getAllPaths()) {
					if (!path.startsWith(prefix)) continue;
					const stat = await fs.stat(path);
					if (stat.isFile)
						entries.set(path.slice(prefix.length), await fs.readFile(path));
				}
				return new Map([...entries].toSorted(([a], [b]) => a.localeCompare(b)));
			},
			catch: (cause) =>
				new PlaygroundError({ message: "Could not read the workspace.", cause }),
		});

		const resolveTarget = (
			raw: string,
			action: string,
		): Effect.Effect<string, PlaygroundError> => {
			const normalized = normalizeWorkspacePath(raw);
			if (normalized === undefined) {
				return Effect.fail(new PlaygroundError({ message: `Invalid path to ${action}.` }));
			}
			return Effect.succeed(`${workspaceRoot}/${normalized}`);
		};

		return PlaygroundRuntime.of({
			files,
			writeFile: (path, content) =>
				resolveTarget(path, "write").pipe(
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
								new PlaygroundError({ message: `Could not write ${path}.`, cause }),
						}),
					),
				),
			renamePath: (from, to) =>
				Effect.all([resolveTarget(from, "rename"), resolveTarget(to, "rename")]).pipe(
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
								new PlaygroundError({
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
								new PlaygroundError({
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
								new PlaygroundError({ message: "The command failed.", cause }),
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
