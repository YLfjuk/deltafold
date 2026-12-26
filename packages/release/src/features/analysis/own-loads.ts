const gap = String.raw`(?:\s|\/\*(?:(?!\*\/)[\s\S]){0,500}\*\/)*`;
const name = String.raw`(?<![.\w$])([\w$]+)`;
const type = String.raw`(?:${gap}:[^;=\n]+)?`;
const quoted = String.raw`"[^"\n]*"|'[^'\n]*'|\`[^\`$\n]*\``;
// A loader that starts at the module, as `require` does.
const created = String.raw`(?:[\w$]+\.)?createRequire${gap}\(${gap}(?:import\.meta\.(?:url|filename)|__filename)${gap},?${gap}\)`;
const constantPattern = new RegExp(
	`${name}${type}${gap}=${gap}(${quoted})(?=${gap}(?:[;,)]|as\\b|satisfies\\b|$)|[ \\t]*\\n)`,
	"g",
);
/** Where a module gives the name `require` a value of its own. */
const boundPattern =
	/\b(?:const|let|var|function|class)\s+require\b|\bimport\s+(?:\*\s*as\s+)?require\b|\{[^{}]*\brequire\b[^{}]*\}\s*(?:=(?![=>])|from\b)/;

const escaped = (names: Iterable<string>) =>
	[...names].map((entry) => entry.replaceAll("$", String.raw`\$`)).join("|");

/**
 * The strings that a module gives to a loader that starts at the module: `require`, another
 * name for it, a `createRequire` of the module, `import()`, or a function that passes its first
 * parameter to one of these. A string can also be in a constant or in a condition. It does not
 * follow other values, so it can miss a string.
 */
export const ownLoadsOf = (text: string): ReadonlySet<string> => {
	const loaders = new Set(boundPattern.test(text) ? [] : ["require"]);
	let known = -1;

	while (known !== loaders.size) {
		known = loaders.size;
		const plain = String.raw`(?:${created}|(?<![.\w$])(?:module\.require|${escaped(loaders) || "(?!)"})(?![\w$]))(?:\.resolve\b)?`;
		const called = String.raw`(?:${plain}|\bimport\b)${gap}(?:\?\.)?${gap}\(${gap}`;
		const aliases = new RegExp(
			`${name}${type}${gap}=(?![=>])${gap}${plain}(?=${gap}(?:[;,)]|as\\b|satisfies\\b|$)|[ \\t]*\\n)`,
			"g",
		);
		const body = String.raw`(?:(?!=>|\bfunction\b)[\s\S]){0,300}?`;
		const wrappers = [
			String.raw`${name}${type}${gap}=${gap}(?:async\b${gap})?\(?${gap}([\w$]+)\b[^=]{0,200}=>${body}${called}\2${gap}[,)]`,
			String.raw`\bfunction\s+([\w$]+)${gap}\(${gap}([\w$]+)\b${body}${called}\2${gap}[,)]`,
		];

		for (const pattern of [aliases, ...wrappers.map((source) => new RegExp(source, "g"))])
			for (const [, loader = ""] of text.matchAll(pattern)) loaders.add(loader);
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
		for (const [part] of value.matchAll(new RegExp(String.raw`${quoted}|[\w$]+`, "g")))
			if (/^["'`]/.test(part)) found.add(part.slice(1, -1));
			else for (const literal of constants.get(part) ?? []) found.add(literal);

	return found;
};
