// The package type-checks without Node.js types, so this declares what the tests use.

// Effect's symlink cannot create Windows junctions.
declare module "node:fs/promises" {
	export function symlink(
		target: string,
		path: string,
		type?: "dir" | "file" | "junction",
	): Promise<void>;
}

declare module "node:child_process" {
	const childProcess: { spawn: (...args: ReadonlyArray<unknown>) => unknown };
	export default childProcess;
}

declare module "node:module" {
	type Context = { readonly parentURL?: string };
	type Resolved = { readonly url: string };

	export function createRequire(url: string): (specifier: string) => unknown;
	export function registerHooks(hooks: {
		readonly resolve: (
			specifier: string,
			context: Context,
			next: (specifier: string, context: Context) => Resolved,
		) => Resolved;
	}): { readonly deregister: () => void };
}
