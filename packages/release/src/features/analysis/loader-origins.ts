import { ReleaseSource } from "../workspace/index.ts";

/** Where the loaders of a module start to resolve relative paths. */
export type LoaderOrigins = {
	/** Root-relative module paths. A loader resolves like an import in one of them. */
	readonly paths: ReadonlyArray<string>;
	/** Whether a loader can also start somewhere that the text does not prove. */
	readonly isUnbounded: boolean;
};

const callPattern = /\bcreateRequire\s*\(\s*((?:[^()]|\([^()]*\))*)\)/g;
const bindingPattern = /\b(?:import|const|let|var)\s*\{[^{}]*\}/g;
const ownPathPattern = /^(?:__filename|import\.meta\.(?:url|filename))$/;
const urlPattern = /^new\s+URL\(\s*(["'`])([^"'`%?#\\$]+)\1\s*,\s*import\.meta\.url\s*,?\s*\)$/;

/** The path that an argument of `createRequire` proves. */
const originOf = (from: string, argument: string) => {
	if (ownPathPattern.test(argument)) return from;

	const [, , path] = urlPattern.exec(argument) ?? [];

	if (path === undefined || !/^\.{1,2}(?:\/|$)/.test(path)) return undefined;

	const target = ReleaseSource.join(ReleaseSource.dirname(from), path);

	// A loader from a directory URL resolves inside that directory.
	return /(?:^|\/)\.{0,2}$/.test(path) ? ReleaseSource.join(target, "index.js") : target;
};

/**
 * Finds the origins of the loaders that a module creates or passes on. Its own `require` and
 * `import()` start at the module. It does not parse the text, so an unclear mention of
 * `createRequire` is unbounded.
 */
export const originsOf = (from: string, text: string): LoaderOrigins => {
	const paths = new Set([from]);
	let isUnbounded = false;

	for (const [, argument = ""] of text.matchAll(callPattern)) {
		const origin = originOf(from, argument.trim().replace(/\s*,$/, ""));

		if (origin === undefined) isUnbounded = true;
		else paths.add(origin);
	}

	const rest = text
		.replace(callPattern, "")
		.replace(bindingPattern, (binding) =>
			/createRequire\s*(?:as\b|:)/.test(binding) ? binding : "",
		);

	return { paths: [...paths], isUnbounded: isUnbounded || rest.includes("createRequire") };
};
