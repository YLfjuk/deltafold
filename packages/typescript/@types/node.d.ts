// The package compiles without Node.js types, so this declares what `src/node` uses.

declare module "node:buffer" {
	export class Buffer extends Uint8Array {
		static byteLength(text: string): number;
		static concat(chunks: ReadonlyArray<Uint8Array>): Buffer;
		static from(text: string, encoding: "base64"): Buffer;
		indexOf(value: number | string, fromIndex?: number): number;
		toString(encoding?: "utf8", start?: number, end?: number): string;
	}
}

declare module "node:child_process" {
	export type Process = {
		readonly stdin: {
			on(event: "error", listener: (error: Error) => void): void;
			write(text: string): void;
			end(): void;
		};
		readonly stdout: { on(event: "data", listener: (chunk: Uint8Array) => void): void };
		once(event: "error", listener: (error: Error) => void): void;
		once(event: "close", listener: (code: number | null, signal: string | null) => void): void;
		kill(signal: "SIGKILL"): boolean;
		readonly exitCode: number | null;
		readonly signalCode: string | null;
	};

	const childProcess: {
		spawn(
			file: string,
			args: ReadonlyArray<string>,
			options: {
				readonly stdio: ["pipe", "pipe", "inherit"];
				readonly windowsHide: boolean;
			},
		): Process;
	};
	export default childProcess;
}

declare module "node:fs" {
	const fs: object;
	export default fs;
}

declare module "node:module" {
	const module: {
		createRequire(url: string): { resolve(specifier: string): string };
	};
	export default module;
}

declare module "node:path" {
	const path: { dirname(path: string): string; join(...paths: ReadonlyArray<string>): string };
	export default path;
}

declare module "node:url" {
	const url: { pathToFileURL(path: string): { readonly href: string } };
	export default url;
}

interface ImportMeta {
	readonly url: string;
}
