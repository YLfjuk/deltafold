import { Predicate } from "effect";

import { ReleaseSource } from "../workspace/index.ts";
import { isDeclarationFile, isRelative, withoutByteOrderMark } from "./syntax.ts";

/** A string in the text of a module. */
export type Literal = {
	readonly text: string;
	/**
	 * `static` is the specifier of an import or of `require`, which loads relative to the
	 * module. A `call` can pass its first argument to a loader with another base.
	 */
	readonly position: "static" | "call" | "other";
	/** Whether it is the specifier of an `import type` or an `export type`. */
	readonly isErased: boolean;
	/** Whether the code uses it to build or to test another string, and not as a whole path. */
	readonly isPart: boolean;
};

/** A file as the strings that lead to it can spell it. */
export type Named = {
	readonly path: string;
	readonly extension: string;
	/** Absolute, canonical, and without the extension. An index also has its directory. */
	readonly forms: ReadonlyArray<string>;
};

const extensionPattern = /\.([cm]?[jt]sx?)$/;
const gap = String.raw`(?:\s|\/\*(?:(?!\*\/)[\s\S]){0,500}\*\/)*`;
const quote = String.raw`(["'\`])((?:(?!\1)[^\n])+)\1`;
const quotedPattern = new RegExp(`(?=${quote})`, "g");
/** A whole string with its escapes. Only a command needs it, so it has a limit. */
const escapedPattern = /(?=(["'`])((?:\\[\s\S]|(?!\1)[^\\\n]){1,1000})\1)/g;
// A loader can have the name `from`, so parentheses count only after the other two.
const staticPattern = new RegExp(
	String.raw`(?:(?<![.\w$])require(?:\.resolve)?${gap}\(|(?<![.\w$])import(?:${gap}\()?|(?<![.\w$])from)${gap}${quote}`,
	"g",
);
const callPattern = new RegExp(
	String.raw`((?<![.\w$])[.\w$]+|[)\]>])(?:\?\.)?${gap}\(${gap}(["'\`])((?:(?!\2)[^\n])+)\2`,
	"g",
);
/** Methods that search a string for their first argument, or put it between others. */
const searchPattern =
	/\.(?:split|join|replace|replaceAll|includes|startsWith|endsWith|indexOf|lastIndexOf)$/;
const plusPattern = /\s*\+/y;
const closingPattern = new RegExp(String.raw`${gap}[,)]`, "y");
// A default import can have the name `type`.
const erasedPattern = /\b(?:import|export)\s+type\s+(?!from\b)[^"'`;]{0,5000}(["'`])([^"'`\n]+)\1/g;
/**
 * Any use of `require` other than a direct call, which can give the name another meaning.
 * Reading its cache or comparing `require.main` does not. A word after it on the same line is
 * prose in a comment.
 */
const loaderPattern = new RegExp(
	String.raw`createRequire|\.require\b|(?<![!=]==?\s*(?=require\.main\s*[)&|?;]))\brequire\b(?!(?:\.resolve)?${gap}\(${gap}(?:"[^"\n]*"|'[^'\n]*'|\`[^\`\n]*\`)${gap}[,)]|-|\.cache\b|\.main\s*[!=]==?|[ \t]+(?!(?:as|in|instanceof|satisfies)\b)[A-Za-z])`,
);

/**
 * A string and the paths that it can stand for. An import can add a query or a fragment to a
 * file, and a URL can escape characters.
 */
export const spellingsOf = (text: string): ReadonlyArray<string> => {
	const plain = text.replace(/(?!^)[?#].*$/, "");
	let decoded = plain;

	if (plain.includes("%")) {
		try {
			decoded = decodeURIComponent(plain);
		} catch {
			// It is a file name with a percent sign.
		}
	}

	return [...new Set([text, plain, decoded])];
};

/** Whether a module can create a loader, pass one on, or bind the name `require`. */
export const passesLoader = (text: string) => loaderPattern.test(text);

/** Whether a module gives `import()` anything but one string. */
const computesImport = (text: string) =>
	/\bimport\s*\(\s*(?!\)|["'`][^"'`$]*["'`]\s*[,)])/.test(text);

/** Whether a module can load a path or a name that it holds in a variable. */
export const loadsValues = (text: string) => passesLoader(text) || computesImport(text);

export const isPackageManifest = (path: string) => /(?:^|\/)package\.json$/i.test(path);

/** Where the literal at the end of a match starts. */
const startOf = (match: RegExpExecArray, literal: string) =>
	match.index + match[0].length - literal.length - 2;

/** A text with the characters that its escapes stand for. */
const unescaped = (text: string) =>
	text.replace(/\\(?:u([\da-f]{4})|([\s\S]))/gi, (_, code?: string, character = "") => {
		if (code !== undefined) return String.fromCharCode(Number.parseInt(code, 16));

		return /[bfnrt]/.test(character) ? " " : character;
	});

/**
 * The arguments of a command that has quotes or escapes. They can have a space, and an
 * argument can be a command itself, as in `sh -c "node 'a b.ts'"`.
 */
const argumentsOf = (command: string): ReadonlyArray<string> => {
	if (!/["'\\]/.test(command)) return [];

	return Array.from(
		command.matchAll(/(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^\s"'\\;&|<>()])+/g),
		([word]) => word,
	).flatMap((word) => {
		const plain = word.replace(
			/"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|\\([\s\S])/g,
			(_, double?: string, single?: string, escaped = "") =>
				double?.replace(/\\(["\\$`])/g, "$1") ?? single ?? escaped,
		);
		const quoted = Array.from(
			word.matchAll(/"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'/g),
			([, double, single = ""]) => double ?? single,
		);

		// A word that does not get shorter has nothing left to read.
		return [...new Set([plain, ...plain.split(/[=,]/), ...quoted])].flatMap((part) =>
			part.length < command.length ? [part, ...argumentsOf(part)] : [part],
		);
	});
};

/** The words of a command, and its arguments without their quotes. */
const wordsOf = (command: string) => [
	...command.split(/[\s"'`,;=&|()<>]+/),
	...argumentsOf(command),
];

/** The paths to code in a command: those with a separator and an extension. */
const pathsInCommand = (command: string) =>
	wordsOf(command).filter((word) => /[\\/].*\.[cm]?[jt]sx?$/i.test(word));

/**
 * The strings of a module, and the paths in those that are commands. It does not parse the
 * text, so it also finds strings in comments and the text between two strings.
 */
export const literalsOf = (text: string): ReadonlyArray<Literal> => {
	const positions = new Map<number, Literal["position"]>();
	const erased = new Set<number>();
	const searched = new Set<number>();
	const isRequireUnproven = passesLoader(text);

	for (const match of text.matchAll(callPattern)) {
		const [, callee = "", , literal = ""] = match;
		// Methods such as `split(".")` take the shortest strings, which are no paths there.
		const isMethod = callee.includes(".") && !/[^./]/.test(literal);
		positions.set(startOf(match, literal), isMethod ? "other" : "call");

		if (searchPattern.test(callee)) searched.add(startOf(match, literal));
	}

	for (const match of text.matchAll(staticPattern)) {
		const [call, , literal = ""] = match;
		closingPattern.lastIndex = match.index + call.length;

		// The string can be only a part of the argument, such as one side of a comparison.
		if (/^(?:require|import)[^"'`]*\(/.test(call) && !closingPattern.test(text)) continue;

		if (!call.startsWith("require") || !isRequireUnproven)
			positions.set(startOf(match, literal), "static");
	}

	for (const match of text.matchAll(erasedPattern)) erased.add(startOf(match, match[2] ?? ""));

	const found = new Map<string, Literal>();

	for (const match of text.matchAll(quotedPattern)) {
		const [, , literal = ""] = match;
		plusPattern.lastIndex = match.index + literal.length + 2;
		const entry: Literal = {
			text: literal,
			position: positions.get(match.index) ?? "other",
			isErased: erased.has(match.index),
			isPart:
				literal.includes("${") ||
				searched.has(match.index) ||
				plusPattern.test(text) ||
				/\+\s*$/.test(text.slice(Math.max(0, match.index - 40), match.index)),
		};
		found.set(JSON.stringify(entry), entry);
	}

	// A string can be a command that holds a path between other words.
	const commands = Array.from(found.values(), (literal) => literal.text).filter((literal) =>
		/\s/.test(literal),
	);

	for (const [, , literal = ""] of text.includes("\\") ? text.matchAll(escapedPattern) : [])
		if (literal.includes("\\")) commands.push(unescaped(literal));

	for (const path of new Set(commands.flatMap(pathsInCommand)))
		found.set(`command:${path}`, {
			text: path,
			position: "other",
			isErased: false,
			isPart: true,
		});

	return [...found.values()];
};

export const nameOf = (path: string, absolute: string): Named => {
	const [, extension = ""] = extensionPattern.exec(absolute) ?? [];
	const stem = absolute.replace(extensionPattern, "");

	return {
		path,
		extension,
		forms: stem.endsWith("/index") ? [stem, stem.slice(0, -"/index".length)] : [stem],
	};
};

/** The end of a path that is certain, without the parts that are computed. */
export const tailOf = (text: string) => {
	const fixed = text.includes("${") ? text.slice(text.lastIndexOf("}") + 1) : text;
	const segments: Array<string> = [];

	for (const segment of fixed
		.replace(/^file:\/\//, "")
		.replace(/\\+/g, "/")
		.split("/")) {
		if (segment === "..") segments.pop();
		else if (segment !== "" && segment !== ".") segments.push(segment);
	}

	return segments.join("/");
};

/** Whether a string is more than dots and slashes, such as `./`, which name a directory. */
export const namesFile = (text: string) => /[^./]/.test(text);

/**
 * Whether a string outside an import could be what a loader gets: a path, a directory such as
 * `.`, or a name that a manifest maps.
 */
export const couldLoad = ({ position, text }: Literal) =>
	position !== "static" &&
	(namesFile(text) || isRelative(text)) &&
	(position === "call" || text.includes("/") || isRelative(text) || !/\s/.test(text));

const isExternal = (text: string) => /^(?!file:)[a-z][a-z\d+.-]+:/i.test(text);

/** Loaders for TypeScript can take the extension of the compiled file. */
const allows = (written: string, { extension }: Named) =>
	written === "" ||
	written === extension ||
	(written.includes("js") &&
		(extension === written.replace("js", "ts") || (written === "js" && extension === "tsx")));

const split = (path: string) => {
	const [, extension = ""] = extensionPattern.exec(path) ?? [];

	return { extension, stem: path.replace(extensionPattern, "") };
};

/** The ways to read a path. A directory can also have a name such as `file.js`. */
const splitsOf = (path: string) => {
	const parts = split(path);

	return parts.extension === "" ? [parts] : [parts, { extension: "", stem: path }];
};

/**
 * Whether a string could be a path to a file from some directory. A single name without
 * `./` counts only with the exact extension, because most such strings are ids.
 */
export const couldName = ({ position, text }: Literal, file: Named) => {
	const tail = tailOf(text);

	if (isExternal(text)) return false;

	// `.` and `..` lead to an index.
	if (tail === "") return isRelative(text) && position !== "other" && file.forms.length > 1;

	return splitsOf(tail).some(
		({ extension, stem }) =>
			stem !== "" &&
			(stem.includes("/") ||
				isRelative(text) ||
				(extension !== "" && extension === file.extension)) &&
			allows(extension, file) &&
			file.forms.some((form) => form === stem || form.endsWith(`/${stem}`)),
	);
};

/** Whether a string ends with the name of a file, below a directory that could be a link. */
export const endsLike = (text: string, file: Named) =>
	!isExternal(text) &&
	(text.includes("/") || isRelative(text)) &&
	namesFile(text) &&
	splitsOf(tailOf(text)).some(
		({ extension, stem }) =>
			allows(extension, file) &&
			file.forms.some((form) => form.endsWith(`/${stem.slice(stem.lastIndexOf("/") + 1)}`)),
	);

/**
 * The parts of a manifest that can be paths: each word, also inside a command, and each whole
 * string, because a path can have a space.
 */
export const tokensOf = (text: string) =>
	[
		...(text.includes("\\") ? [text, unescaped(text)] : [text]).flatMap((source) =>
			source.split(/[\s"'`,;=&|()<>]+/),
		),
		...Array.from(text.matchAll(/"((?:[^"\\\n]|\\.)*)"/g), ([, string = ""]) =>
			unescaped(string),
		).flatMap((string) => [string, ...wordsOf(string)]),
	].flatMap((token) => (token === "" ? [] : spellingsOf(token)));

const valuesOf = (value: unknown): ReadonlyArray<string> => {
	if (typeof value === "string") return [value];

	return Array.isArray(value) || Predicate.isObject(value)
		? Object.values(value).flatMap(valuesOf)
		: [];
};

const keysOf = (value: unknown): ReadonlyArray<string> => {
	if (Array.isArray(value)) return value.flatMap(keysOf);

	return Predicate.isObject(value)
		? Object.entries(value).flatMap(([key, entry]) => [key, ...keysOf(entry)])
		: [];
};

/**
 * The parts of a JSON file that look like a path or like a private name, also in a key or in a
 * longer string. A module can load each one that leads to a file.
 */
export const pathsInJson = (text: string) =>
	[...new Set(tokensOf(text))].filter((token) => isRelative(token) || token.startsWith("#"));

/**
 * The strings of a JSON file. They count as strings of the module that loads the file. The keys
 * of a manifest are names or subpaths, so they are not among them.
 */
export const literalsInJson = (path: string, text: string): ReadonlyArray<Literal> => {
	let parsed: unknown;

	try {
		parsed = JSON.parse(withoutByteOrderMark(text));
	} catch {
		return [];
	}

	const own =
		isPackageManifest(path) && Predicate.hasProperty(parsed, "name") ? parsed.name : undefined;

	const strings = [...valuesOf(parsed), ...(isPackageManifest(path) ? [] : keysOf(parsed))];

	return Array.from(new Set(strings), (value) => ({
		text: value,
		position: "other",
		isErased: false,
		// These do not load: a pattern, a declaration file, and the name of the package itself.
		isPart: value.includes("*") || isDeclarationFile(value) || value === own,
	}));
};

/** What the wildcard `*` of an absolute path stands for in the path of a file, if it fits. */
export const captureOf = (target: string, file: Named) => {
	const { extension, stem } = split(target);

	if (!allows(extension, file)) return undefined;

	const [start = "", ...rest] = stem
		.split("*")
		.map((part) => part.replace(/[\\^$.|?+()[\]{}]/g, String.raw`\$&`));
	const pattern = new RegExp(
		`^${start}${rest.map((part, index) => `${index === 0 ? "(.+)" : String.raw`\1`}${part}`).join("")}$`,
	);

	for (const form of file.forms) {
		const match = pattern.exec(form);

		if (match !== null) return match[1] ?? "";
	}

	return undefined;
};

/**
 * Whether a manifest names a file. Its paths start at its own directory. A command in a
 * script can start elsewhere, so a longer path also counts by its end.
 */
export const manifestNames = (
	text: string,
	path: string,
	{
		absolute,
		canonical,
	}: { readonly [key in "absolute" | "canonical"]: (path: string) => string },
	file: Named,
) => {
	const directory = ReleaseSource.dirname(path);

	// An escape can stand for a capital letter, so fold the case last.
	return tokensOf(text)
		.map(canonical)
		.some((token) => {
			if (isExternal(token)) return false;

			// In a config, a wildcard with more text beside it can give a file another name. For
			// a package, analysis knows the names.
			if (token.includes("*"))
				return (
					!isPackageManifest(path) &&
					/^[^*]*(?:[^*/]\*|\*[^*./])[^*/]*$/.test(token) &&
					captureOf(absolute(ReleaseSource.join(directory, token)), file) !== undefined
				);

			const target = absolute(ReleaseSource.join(directory, token));

			return (
				(namesFile(token) &&
					splitsOf(target).some(
						({ extension, stem }) =>
							allows(extension, file) && file.forms.includes(stem),
					)) ||
				splitsOf(tailOf(token)).some(
					({ extension, stem }) =>
						stem.includes("/") &&
						allows(extension, file) &&
						file.forms.some((form) => form.endsWith(`/${stem}`)),
				)
			);
		});
};
