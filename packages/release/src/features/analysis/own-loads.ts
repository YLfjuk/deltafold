import { unescaped } from "./mentions.ts";

/** What a module gives to a loader that starts at the module. */
export type OwnLoads = {
	/** The fixed strings that such a loader gets. */
	readonly names: ReadonlySet<string>;
	/** Whether such a loader also gets a value that analysis cannot reduce to fixed strings. */
	readonly isPartial: boolean;
};

const gap = String.raw`\s*`;
const name = String.raw`(?<![.\w$])([\w$]+)`;
const type = String.raw`(?:${gap}:[^;=\n]+)?`;
const quoted = String.raw`"[^"\n]*"|'[^'\n]*'|\`[^\`$\n]*\``;
const partPattern = new RegExp(String.raw`${quoted}|\?\?|\?\.|&&|\|\||[?:]|[\w$]+`, "g");
/** A location in one of these calls stays the same file. */
const converter = String.raw`(?:[\w$]+\.)?(?:fileURLToPath|pathToFileURL)`;
/** The arguments of a call with only the location of the module. `names` are constants for it. */
const ownArguments = (names: string) => {
	const location = String.raw`(?:import\.meta\.(?:url|filename)|(?<![.\w$])(?:${names || "(?!)"})(?![\w$]))`;

	return String.raw`${gap}\(${gap}(?:${location}|${converter}${gap}\(${gap}${location}${gap},?${gap}\))${gap},?${gap}\)`;
};
/** Makes a loader that starts at the module, as `require` does. */
const createdBy = (names: string, locations: string) =>
	String.raw`(?:[\w$]+\.)?(?<![\w$])(?:${names})${ownArguments(locations)}`;
const constantPattern = new RegExp(
	`${name}${type}${gap}=${gap}(${quoted})(?=${gap}(?:[;,)]|as\\b|satisfies\\b|$)|[ \\t]*\\n)`,
	"g",
);
/** Where a name gets a value, also in a loop or as one of several names. */
const assignedPattern = new RegExp(
	String.raw`${name}${type}${gap}(?:\|\||&&|\?\?)?=(?![=>])|\bfor\b[^(\n]*\(${gap}(?:(?:const|let|var)\s+)?([\w$]+)\s+(?:of|in)\b|[[{]([^[\]{};]*)[\]}]${gap}=(?![=>])`,
	"g",
);
/** The names of the module's own paths. */
export const ownPaths: ReadonlySet<string> = new Set(["__dirname", "__filename"]);
/** The names that a module binds, by the place where they start. */
const boundPattern =
	/\b(?:const|let|var|function|class)\s+([\w$]+)|\bimport\s+(?:type\s+)?(?:\*\s*as\s+)?([\w$]+)|\{([^{}]*)\}\s*(?:=(?![=>])|from\b)/g;
const skippedPattern =
	/"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const ambientPattern = /\bdeclare\s+(?:const|let|var|function)\s[^;\n]*/g;

/** A string with the characters that its escapes stand for. A tag gets the escapes themselves. */
const plainString = (part: string, start: number, source: string) => {
	const plain = part.includes("\\") ? unescaped(part.slice(1, -1)) : "";

	return plain === "" ||
		/["'`\n]|\\$|\$\{/.test(plain) ||
		(part.startsWith("`") && /[\w$)\]]/.test(source[start - 1] ?? ""))
		? part
		: `${part.slice(0, 1)}${plain}${part.slice(-1)}`;
};

const escaped = (names: Iterable<string>) =>
	[...names].map((entry) => entry.replaceAll("$", String.raw`\$`)).join("|");

/** The names that a module binds outside every block. */
const outerNamesOf = (text: string) => {
	const names = new Set<string>();
	const plain = text.replace(skippedPattern, (part) => " ".repeat(part.length));
	let depth = 0;
	let position = 0;

	for (const match of plain.matchAll(boundPattern)) {
		for (; position < match.index; position++) {
			if (plain[position] === "{") depth++;
			else if (plain[position] === "}") depth--;
		}

		if (depth > 0) continue;

		const [, declared, imported, listed = ""] = match;

		for (const found of [
			declared,
			imported,
			...(listed.match(/[\w$]+(?=\s*(?:,|=|$))/g) ?? []),
		])
			if (found !== undefined) names.add(found);
	}

	return { names, plain };
};

/** The text of a module without comments, and with the characters that escapes stand for. */
const readable = (source: string) =>
	source
		.replaceAll("\r\n", "\n")
		.replace(skippedPattern, (part, start: number, whole: string) =>
			part.startsWith("/") ? " " : plainString(part, start, whole),
		)
		.replace(ambientPattern, " ")
		// `load((path))` gives the same as `load(path)`.
		.replace(/\((\s*\([^()]*\)\s*)\)/g, (_, inner: string) => inner);

/** The names that a module binds only to its own location. */
const locationsIn = (text: string) => {
	const own = String.raw`(?:import\.meta\.(?:url|filename)|__filename\b)`;
	const names = new Set(outerNamesOf(text).names.has("__filename") ? [] : ["__filename"]);
	const values = new Map<string, Array<string>>();

	for (const [, bound = "", value = ""] of text.matchAll(
		new RegExp(
			String.raw`${name}${type}${gap}(?:\+|\|\||&&|\?\?)?=(?![=>])${gap}([^;\n]*(?:\n\s*[.?+|&[(,:][^;\n]*)*)`,
			"g",
		),
	))
		values.set(bound, [...(values.get(bound) ?? []), value.trim()]);

	for (let known = -1; known !== names.size;) {
		known = names.size;
		const location = String.raw`(?:${own}|(?:${escaped(names) || "(?!)"}))`;
		const pattern = new RegExp(
			String.raw`^(?:${location}|${converter}${gap}\(${gap}${location}${gap},?${gap}\))(?:\s+(?:as|satisfies)\s.*)?$`,
		);

		for (const [bound, given] of values)
			if (given.every((value) => pattern.test(value))) names.add(bound);
	}

	return escaped(names);
};

const depthAt = (plain: string, end: number) =>
	plain.slice(0, end).split("{").length - plain.slice(0, end).split("}").length;

/** The strings and names that an argument can stand for. A condition is not among them. */
const valuesIn = (argument: string) => {
	const values: Array<string> = [];
	let branch: Array<string> = [];

	for (const [part] of argument.matchAll(partPattern)) {
		if (part === "?" || part === "&&") branch = [];
		else if (part === ":" || part === "||" || part === "??") {
			values.push(...branch);
			branch = [];
		} else if (part !== "?.") branch.push(part);
	}

	return [...values, ...branch];
};

/**
 * The first argument of a call, or `undefined` when the module computes it from parts. `masked`
 * is the text without the contents of its strings.
 */
const argumentAt = (text: string, masked: string, start: number) => {
	let depth = 0;
	let end = start;

	for (; end < masked.length; end++) {
		const character = masked[end] ?? "";

		if (depth === 0 && /[,)]/.test(character)) break;

		if (/[([{]/.test(character)) depth++;
		else if (/[)\]}]/.test(character)) depth--;
	}

	const argument = text.slice(start, end).replace(/\s(?:as|satisfies)\s[^"'`]*$/, "");

	return argument.trim() === "" || masked.slice(start, end).includes("+") ? undefined : argument;
};

/**
 * The strings that a module gives to a loader that starts at the module: `require`, another
 * name for it, a `createRequire` of the module, `import()`, or a function that passes its first
 * parameter to one of these. A string can also be in a constant or in a condition. When such a
 * loader gets anything else, the result is partial, unless the module computes a path there.
 *
 * It reads only the text, for files that no project includes. It ignores comments. A name from
 * an inner block counts unless the module gives the same name another meaning.
 */
export const ownLoadsOf = (source: string): OwnLoads => {
	const text = readable(source);
	const created = createdBy(
		escaped([
			"createRequire",
			...Array.from(
				text.matchAll(/\bcreateRequire["']?\s*(?::|\bas\b)\s*([\w$]+)/g),
				([, renamed = ""]) => renamed,
			),
		]),
		locationsIn(text),
	);
	const { names: outer, plain } = outerNamesOf(text);
	const loaders = new Set(outer.has("require") ? [] : ["require"]);
	const add = (loader: string, index: number) => {
		if (!outer.has(loader) || depthAt(plain, index) === 0) loaders.add(loader);
	};
	const parameters = new Set<string>();
	let known = -1;

	while (known !== loaders.size) {
		known = loaders.size;
		const loader = String.raw`(?:${created}|(?<![.\w$])(?:module\.require|${escaped(loaders) || "(?!)"})(?![\w$]))(?:\.resolve\b)?`;
		const called = String.raw`(?:${loader}|\bimport\b)${gap}(?:\?\.)?${gap}\(${gap}`;
		const aliases = new RegExp(
			`${name}${type}${gap}=(?![=>])${gap}${loader}(?=${gap}(?:[;,)]|as\\b|satisfies\\b|$)|[ \\t]*\\n)`,
			"g",
		);
		const body = String.raw`(?:(?!=>|\bfunction\b)[\s\S]){0,300}?`;
		const wrappers = [
			String.raw`${name}${type}${gap}=${gap}(?:async\b${gap})?\(?${gap}([\w$]+)\b[^=]{0,200}=>${body}${called}\2${gap}[,)]`,
			String.raw`\bfunction\s+([\w$]+)${gap}\(${gap}([\w$]+)\b${body}${called}\2${gap}[,)]`,
		];

		for (const pattern of [aliases, ...wrappers.map((wrapper) => new RegExp(wrapper, "g"))])
			for (const { 1: found = "", 2: parameter, index } of text.matchAll(pattern)) {
				add(found, index);

				if (parameter !== undefined) parameters.add(parameter);
			}
	}

	const constants = new Map<string, Array<string>>();
	const assignments = new Map<string, number>();

	for (const [, constant = "", literal = ""] of text.matchAll(constantPattern))
		constants.set(constant, [...(constants.get(constant) ?? []), literal.slice(1, -1)]);

	// A name can also get a value that is not a string.
	for (const [, single, looped, listed = ""] of text.matchAll(assignedPattern))
		for (const assigned of [single, looped, ...(listed.match(/[\w$]+/g) ?? [])])
			if (assigned !== undefined)
				assignments.set(assigned, (assignments.get(assigned) ?? 0) + 1);

	const declared = new Set(
		Array.from(text.matchAll(/\b(?:const|let|var)\s+([\w$]+)/g), ([, found = ""]) => found),
	);
	const names = new Set<string>();
	const loader = String.raw`(?:${created}|(?<![.\w$])(?:module\.require|import|${escaped(loaders) || "(?!)"})(?![\w$]))(?:\.resolve\b)?`;
	const call = new RegExp(String.raw`(?<!\bfunction\s+)${loader}${gap}(?:\?\.)?${gap}\(`, "g");
	const masked = text.replace(skippedPattern, (part) =>
		(part.includes("${") ? "+" : "_").repeat(part.length),
	);
	// `paths.map(require)` and `{ load: require }` hide what the loader gets.
	let isPartial = new RegExp(
		String.raw`[(,:[{]${gap}${loader}${gap}[,)\]}]|${loader}${gap}\.(?:apply|bind|call)\b`,
	).test(text);

	for (const { 0: start, index } of text.matchAll(call)) {
		const argument = argumentAt(text, masked, index + start.length);

		if (argument === undefined) continue;

		if (/[()[\]{}]/.test(argument.replace(skippedPattern, ""))) {
			isPartial = true;
			continue;
		}

		for (const part of valuesIn(argument)) {
			const literals = constants.get(part) ?? [];

			if (/^["'`]/.test(part)) names.add(part.slice(1, -1));
			else for (const literal of literals) names.add(literal);

			// The calls of a wrapper give its parameter, unless the wrapper assigns another value.
			if (
				!/^["'`]/.test(part) &&
				!ownPaths.has(part) &&
				((!parameters.has(part) && (literals.length === 0 || !declared.has(part))) ||
					literals.length < (assignments.get(part) ?? 0))
			)
				isPartial = true;
		}
	}

	return { names, isPartial };
};

const nodeModule = String.raw`["'](?:node:)?module["']`;

/**
 * Whether a module that no project includes uses the `createRequire` of Node in any way that
 * does not prove that the loader starts at the module. Like `ownLoadsOf`, it reads only the
 * text. A use counts unless it is a call with the location of the module or a constant that
 * gives the function another name.
 */
export const startsElsewhereIn = (source: string) => {
	// A sentence can name the function too.
	const text = readable(source).replace(skippedPattern, (part) =>
		/\bcreateRequire\b/.test(part) && !/^.createRequire.$|\$\{/.test(part) ? '""' : part,
	);

	if (!new RegExp(nodeModule).test(text)) return false;

	if (
		new RegExp(
			String.raw`\bexport\s*(?:\*[^;\n]*|\{[^{}]*\b(?:createRequire|default|Module)\b[^{}]*\}\s*)\bfrom\s*${nodeModule}`,
		).test(text)
	)
		return true;

	/** Where the module lists the function in an import or a pattern, which does not use it. */
	const listed = new Set<number>();
	const creators = new Set<string>();
	/** Whether the module gives the name `createRequire` to something else. */
	let isOther = /\b(?:const|let|var|function)\s+createRequire\b/.test(text);

	for (const { 0: list, 1: imported, 2: loaded, index } of text.matchAll(
		/(?<!\bexport\s*)\{[^{}]*\}\s*(?:from\s*["']([^"'\n]*)["']|=(?![=>])\s*(?:await\s+)?(?:(?:require|import)\s*\(\s*["']([^"'\n]*)["'])?|\)\s*(?:=>|\{))/g,
	)) {
		const from = imported ?? loaded;

		for (const { 0: entry, 1: key = "", 2: renamed, index: at } of list.matchAll(
			/(?<![.\w$])(["']?createRequire["']?)(?:\s*(?::|\bas\b)\s*([\w$]+))?(?=\s*[,}=])/g,
		)) {
			listed.add(index + at + key.search(/\w/));

			if (renamed !== undefined) listed.add(index + at + entry.length - renamed.length);

			if (from === undefined || /^(?:node:)?module$/.test(from))
				creators.add(renamed ?? "createRequire");
			else isOther ||= renamed === undefined;
		}
	}

	const own = new RegExp(
		String.raw`^["']?${gap}\]?${gap}\)*${gap}(?:\?\.)?${ownArguments(locationsIn(text))}`,
	);
	const alias = new RegExp(
		String.raw`(?<!\bexport\s+)\b(?:const|let|var)\s+([\w$]+)${type}${gap}=${gap}[^=;,\n]*$`,
	);

	for (let known = -1; known !== creators.size;) {
		known = creators.size;

		for (const { 0: use, index } of text.matchAll(
			new RegExp(
				String.raw`(?<![\w$])createRequire(?![\w$])|(?<![.\w$])(?:${escaped(creators) || "(?!)"})(?![\w$])`,
				"g",
			),
		)) {
			const before = text.slice(0, index);
			const after = text.slice(index + use.length);
			const isMember = /(?:\.|\[\s*["'])\s*$/.test(before);

			if (
				listed.has(index) ||
				(!isMember && !creators.has(use) && isOther) ||
				/\b(?:const|let|var)\s+$/.test(before) ||
				own.test(after)
			)
				continue;

			const [, renamed] = /^["']?\]?[ \t]*(?:;|$|\n\s*(?![\s(.?[`]))/.test(after)
				? (alias.exec(before.slice(before.lastIndexOf("\n") + 1)) ?? [])
				: [];

			if (renamed === undefined) return true;

			creators.add(renamed);
		}
	}

	return false;
};
