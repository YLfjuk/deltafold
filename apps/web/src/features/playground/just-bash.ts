import { Effect, Layer } from "effect";
import { Bash, defineCommand, InMemoryFs } from "just-bash";

import { PlaygroundError, PlaygroundRuntime } from "./runtime";
import type { Files, Terminal } from "./runtime";

/** The working directory of every command, and the root of the workspace files. */
export const workspaceRoot = "/workspace";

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

		return PlaygroundRuntime.of({
			files,
			writeFile: (path, content) =>
				Effect.tryPromise({
					try: () => fs.writeFile(`${workspaceRoot}/${path}`, content),
					catch: (cause) =>
						new PlaygroundError({ message: `Could not write ${path}.`, cause }),
				}),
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
