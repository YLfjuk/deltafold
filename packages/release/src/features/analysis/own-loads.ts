const gap = String.raw`\s*`;
const name = String.raw`(?<![.\w$])([\w$]+)`;
const type = String.raw`(?:${gap}:[^;=\n]+)?`;
const quoted = String.raw`"[^"\n]*"|'[^'\n]*'|\`[^\`$\n]*\``;
const partPattern = new RegExp(String.raw`${quoted}|\?\?|\?\.|&&|\|\||[?:]|[\w$]+`, "g");
/** Makes a loader that starts at the module, as `require` does. */
const createdBy = (names: string) =>
	String.raw`(?:[\w$]+\.)?(?<![\w$])(?:${names})${gap}\(${gap}(?:import\.meta\.(?:url|filename)|__filename)${gap},?${gap}\)`;
const constantPattern = new RegExp(
	`${name}${type}${gap}=${gap}(${quoted})(?=${gap}(?:[;,)]|as\\b|satisfies\\b|$)|[ \\t]*\\n)`,
	"g",
);
/** The names that a module binds, by the place where they start. */
const boundPattern =
	/\b(?:const|let|var|function|class)\s+([\w$]+)|\bimport\s+(?:type\s+)?(?:\*\s*as\s+)?([\w$]+)|\{([^{}]*)\}\s*(?:=(?![=>])|from\b)/g;
const skippedPattern =
	/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const ambientPattern = /\bdeclare\s+(?:const|let|var|function)\s[^;\n]*/g;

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
 * The strings that a module gives to a loader that starts at the module: `require`, another
 * name for it, a `createRequire` of the module, `import()`, or a function that passes its first
 * parameter to one of these. A string can also be in a constant or in a condition.
 *
 * It reads only the text, for files that no project includes. It ignores comments. A name from
 * an inner block counts unless the module gives the same name another meaning.
 */
export const ownLoadsOf = (source: string): ReadonlySet<string> => {
	const text = source
		.replaceAll("\r\n", "\n")
		.replace(skippedPattern, (part) => (part.startsWith("/") ? " " : part))
		.replace(ambientPattern, " ")
		// `load((path))` gives the same as `load(path)`.
		.replace(/\((\s*\([^()]*\)\s*)\)/g, (_, inner: string) => inner);
	const created = createdBy(
		escaped([
			"createRequire",
			...Array.from(
				text.matchAll(/\bcreateRequire["']?\s*(?::|\bas\b)\s*([\w$]+)/g),
				([, renamed = ""]) => renamed,
			),
		]),
	);
	const { names: outer, plain } = outerNamesOf(text);
	const loaders = new Set(outer.has("require") ? [] : ["require"]);
	const add = (loader: string, index: number) => {
		if (!outer.has(loader) || depthAt(plain, index) === 0) loaders.add(loader);
	};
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
			for (const { 1: found = "", index } of text.matchAll(pattern)) add(found, index);
	}

	const constants = new Map<string, Array<string>>();

	for (const [, constant = "", literal = ""] of text.matchAll(constantPattern))
		constants.set(constant, [...(constants.get(constant) ?? []), literal.slice(1, -1)]);

	const found = new Set<string>();
	const argument = new RegExp(
		String.raw`(?:${created}|(?<![.\w$])(?:module\.require|import|${escaped(loaders) || "(?!)"})(?![\w$]))(?:\.resolve\b)?${gap}(?:\?\.)?${gap}\(((?:${quoted}|[^()"'\`,+[\]{}])*)${gap}[,)]`,
		"g",
	);

	for (const [, value = ""] of text.matchAll(argument))
		for (const part of valuesIn(value))
			if (/^["'`]/.test(part)) found.add(part.slice(1, -1));
			else for (const literal of constants.get(part) ?? []) found.add(literal);

	return found;
};
