import { unescaped } from "./mentions.ts";

export const gap = String.raw`\s*`;
export const name = String.raw`(?<![.\w$])([\w$]+)`;
export const type = String.raw`(?:${gap}:[^;=\n]+)?`;
export const skippedPattern =
	/"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const ambientPattern = /\bdeclare\s+(?:const|let|var|function)\s[^;\n]*/g;

/** A regular expression with a quote, after which this reading could take code for a string. */
const quotedRegexPattern = /(?:[=(,:;!&|?{}\n]|\breturn)\s*\/(?![/*])(?:[^\n/\\]|\\.)*["'`]/;

/** A string with the characters that its escapes stand for. A tag gets the escapes themselves. */
const plainString = (part: string, start: number, source: string) => {
	const plain = part.includes("\\") ? unescaped(part.slice(1, -1)) : "";

	return plain === "" ||
		/["'`\n]|\\$|\$\{/.test(plain) ||
		(part.startsWith("`") && /[\w$)\]]/.test(source[start - 1] ?? ""))
		? part
		: `${part.slice(0, 1)}${plain}${part.slice(-1)}`;
};

export const escaped = (names: Iterable<string>) =>
	[...names].map((entry) => entry.replaceAll("$", String.raw`\$`)).join("|");

/** The text of a module without comments, and with the characters that escapes stand for. */
export const readable = (source: string) =>
	source
		.replaceAll("\r\n", "\n")
		.replace(skippedPattern, (part, start: number, whole: string) =>
			part.startsWith("/") ? " " : plainString(part, start, whole),
		)
		.replace(ambientPattern, " ")
		// `load((path))` gives the same as `load(path)`.
		.replace(/\((\s*\([^()]*\)\s*)\)/g, (_, inner: string) => inner);

/** The end of a statement. A line that starts like one of these continues the value. */
const end = String.raw`[ \t]*(?:;|$|\n\s*(?![\s.?+*/%&|<=>,([\x60-]))`;
const isNodeModule = (specifier: string) => /^(?:node:)?module$/.test(specifier);

/** The names in a list of an import or a pattern, with the names that the module gives them. */
const entriesOf = (list: string) =>
	Array.from(
		list.matchAll(/(?<![.\w$"'])([\w$]+)(?:\s*(?::|\bas\b)\s*([\w$]+))?(?=\s*[,}])/g),
		({ 1: key = "", 2: renamed = key, index }) => ({ index, key, renamed }),
	);

/** Reads the parentheses of a text whose strings have no contents. */
const parenthesesOf = (masked: string) => {
	const pairs = new Map<number, number>();
	const around = new Map<number, number>();
	const open: Array<number> = [];

	for (const { 0: mark, index } of masked.matchAll(/[()[\]{},]/g))
		if (mark === ",") around.set(index, open.at(-1) ?? -1);
		else if (/[([{]/.test(mark)) open.push(index);
		else {
			const start = open.pop() ?? -1;
			pairs.set(start, index);
			around.set(index, start);
		}

	/** Whether what follows a parenthesis shows that it has parameters or a condition. */
	const opensBlock = (start: number) =>
		/^\s*(?:\{|=>|:)/.test(masked.slice((pairs.get(start) ?? masked.length) + 1)) ||
		/(?:\bfunction\b\s*\*?\s*[\w$]*|\bcatch|\bfor)\s*$/.test(masked.slice(0, start));

	/** Whether a place is in a pattern that code gives a value, as in `[name] = values`. */
	const isInPattern = (at: number) =>
		Array.from(pairs).some(
			([start, stop]) =>
				start < at &&
				at < stop &&
				/[[{]/.test(masked[start] ?? "") &&
				/^\s*(?:=(?![=>])|(?:of|in)\b)/.test(masked.slice(stop + 1)),
		);

	return {
		isInPattern,
		opensBlock,
		/** Whether the value that ends at a comma or a parenthesis is an argument. */
		isArgument: (at: number) => {
			const start = around.get(at) ?? -1;

			return masked[start] === "(" && !opensBlock(start);
		},
	};
};

/**
 * Finds the loaders that a module makes with the `createRequire` of Node, for a module that no
 * project includes. It reads only the text, so it accepts only a few spellings: a call of the
 * function with the location of the module, where a constant can hold each of them. Any other
 * use counts as a loader that starts elsewhere. `text` is `source` after `readable`.
 */
export const ownCreationsIn = (source: string, text: string) => {
	const masked = text.replace(skippedPattern, (part) =>
		part.includes("${") ? part : `"${"_".repeat(part.length - 2)}"`,
	);
	const { isArgument, isInPattern, opensBlock } = parenthesesOf(masked);
	const placesOf = (word: string) =>
		Array.from(
			masked.matchAll(new RegExp(String.raw`(?<![\w$])${escaped([word])}(?![\w$])`, "g")),
			({ index }) => ({
				index,
				before: masked.slice(Math.max(0, index - 200), index),
				after: masked.slice(index + word.length),
			}),
		);

	/** Whether a use of a name only reads it. */
	const isReadAt = (
		word: string,
		{ after, before, index }: ReturnType<typeof placesOf>[number],
	) => {
		const next = /^\s*/.exec(after)?.[0].length ?? 0;

		if (/^[,)]/.test(after.slice(next))) return isArgument(index + word.length + next);

		return (
			(/\$\{\s*$/.test(before) && after.startsWith("}")) ||
			/^\s*(?:\.(?!\.)|\?\.|\+(?![+=])|[!=]==?)/.test(after) ||
			(/(?:[^=!<>+|&?]=|\breturn)\s*$/.test(before) && /^[ \t]*(?:[;\n]|$)/.test(after))
		);
	};

	/** Whether every other use of a name only reads it, so that it has one value everywhere. */
	const isOnlyRead = (word: string, declaration?: number) =>
		placesOf(word).every(
			(place) =>
				place.index === declaration ||
				/(?:^|[^.])\.\s*$/.test(place.before) ||
				isReadAt(word, place),
		);

	/** Whether nothing can change `import.meta`, as far as the text shows. */
	const isMetaKept = Array.from(
		masked.matchAll(/\bimport\s*\.\s*meta(?![\w$])(\s*\??\.\s*[\w$]+)*/g),
	).every(({ 0: whole, 1: member, index }) => {
		const before = masked.slice(Math.max(0, index - 40), index);
		const after = masked.slice(index + whole.length);

		return member === undefined
			? /\}\s*=\s*$/.test(before) && !/^\s*(?:\[|\?\.)/.test(after)
			: !/(?:\+\+|--|\bdelete)\s*$/.test(before) &&
					!/^\s*(?:\[[^\]]*\]\s*)*(?:\+\+|--|(?:[-+*/%&|^]|\*\*|&&|\|\||\?\?|<<|>>>?)?=(?![=>]))/.test(
						after,
					) &&
					!isInPattern(index);
	});
	const lists = Array.from(
		text.matchAll(
			/(\bexport\s*)?(\bimport\s*(?:[\w$]+\s*,\s*)?|\bconst\s*)(\{[^{}]*\})\s*(?:from\s*|=\s*(?:await\s+)?(?:import|require|(?:[\w$]+\.)*getBuiltinModule)\s*\(\s*)(["'`])([^"'`\n]*)\4(?=\s*(?:[;),]|with\b|$)|[ \t]*\n)|(\bexport\s*)?(\bconst\s*)(\{[^{}]*\})\s*=\s*[\w$.]+(?=[ \t]*(?:;|\n|$))/g,
		),
		({
			0: whole,
			1: exported,
			2: first,
			3: from,
			5: specifier,
			6: alsoExported,
			7: second,
			8: other,
			index,
		}) => {
			const start = `${exported ?? alsoExported ?? ""}${first ?? second ?? ""}`;
			const list = from ?? other ?? "";

			return {
				isExported: (exported ?? alsoExported) !== undefined,
				specifier,
				entries: entriesOf(list).map((entry) => ({
					...entry,
					index: index + whole.indexOf(list, start.length) + entry.index,
				})),
			};
		},
	);

	/** Whether a name is only the function of `node:url` that has it. */
	const isConverter = (word: string) => {
		const imported = lists
			.filter(({ specifier }) => /^(?:node:)?url$/.test(specifier ?? ""))
			.flatMap(({ entries }) => entries)
			.filter(({ key, renamed }) => key === word && renamed === word);

		return (
			imported.length > 0 &&
			placesOf(word).every(({ after, before, index }) => {
				if (imported.some((entry) => entry.index === index)) return true;

				const start = index + word.length + (/^\s*/.exec(after)?.[0].length ?? 0);

				return masked[start] === "("
					? !opensBlock(start) && !/\bfunction\s*$/.test(before)
					: isOnlyRead(word, index);
			})
		);
	};

	const urls = new Set<string>();
	/** Names of `URL` objects, which other code could change. */
	const objects = new Set<string>();
	const paths = new Set(isOnlyRead("__filename") ? ["__filename"] : []);
	const oneOf = (words: Iterable<string>) =>
		`(?<![.\\w$])(?:${escaped(words) || "(?!)"})(?![\\w$])`;
	const converted = (word: string, location: string) =>
		isConverter(word)
			? String.raw`(?<![.\w$])${word}${gap}\(${gap}${location}${gap},?${gap}\)`
			: "(?!)";
	const metaOf = (member: string) => (isMetaKept ? String.raw`import\.meta\.${member}` : "(?!)");
	const urlOf = () => `(?:${metaOf("url")}|${oneOf(urls)})`;
	const objectOf = () => {
		const path = `(?:${metaOf("filename")}|${oneOf(paths)})`;

		return `(?:${oneOf(objects)}|${converted("pathToFileURL", path)})`;
	};
	const pathOf = () => {
		const url = `(?:${urlOf()}|${oneOf(objects)})`;

		return `(?:${metaOf("filename")}|${oneOf(paths)}|${converted("fileURLToPath", url)})`;
	};
	/** Whether a name is only what these functions get, so that no code can change its value. */
	const isOnlyPassed = (word: string, declaration: number) =>
		!/\bexport\s+(?:const|let|var)\s+$/.test(masked.slice(0, declaration)) &&
		placesOf(word).every(
			({ after, before, index }) =>
				index === declaration ||
				(/(?<![.\w$])(?:createRequire|fileURLToPath)\s*\(\s*$/.test(before) &&
					/^\s*,?\s*\)/.test(after)),
		);
	const countOf = () => urls.size + objects.size + paths.size;

	for (let known = -1; known !== countOf();) {
		known = countOf();

		for (const [locations, pattern, isKept] of [
			[urls, urlOf(), isOnlyRead],
			[objects, objectOf(), isOnlyPassed],
			[paths, pathOf(), isOnlyRead],
		] as const)
			for (const { 0: start, 1: word = "", index } of masked.matchAll(
				new RegExp(
					String.raw`\b(?:const|let|var)\s+([\w$]+)${type}${gap}=${gap}${pattern}(?:\s+(?:as|satisfies)\s[^;\n]*)?(?=${end})`,
					"g",
				),
			))
				if (isKept(word, index + start.search(/\s/) + (/\s+/.exec(start)?.[0].length ?? 0)))
					locations.add(word);
	}

	const location = String.raw`(?:\?\.)?${gap}\(${gap}(?:${urlOf()}|${objectOf()}|${pathOf()})${gap},?${gap}\)`;
	const ownCall = new RegExp(`^${gap}${location}`);
	const creators = new Set<string>();
	/** Where a list names the function, which does not use it. */
	const listed = new Set<number>();
	/** Whether the module gives the name `createRequire` to something else, and names no module. */
	const isLocal =
		/\b(?:const|let|var|function)\s+createRequire\b|\bcreateRequire\s*\([^()]*\)\s*\{/.test(
			masked,
		) && !/["'`](?:node:)?module["'`]/.test(text);

	/** Whether the name `createRequire` alone stands for the function of another module. */
	let isImported = false;

	for (const { entries, isExported, specifier } of lists)
		for (const { index, key, renamed } of entries) {
			if (key !== "createRequire" || isExported) continue;

			listed.add(index);

			// Another name for a module can stand for the one of Node.
			if (specifier === undefined || isNodeModule(specifier)) {
				creators.add(renamed);

				// The new name is not a use either.
				for (const place of placesOf(renamed))
					if (/createRequire\s*(?::|\bas)\s*$/.test(place.before))
						listed.add(place.index);
			} else isImported ||= renamed === key;
		}

	let startsElsewhere =
		/\bexport\s*(?:\*[^;\n]*|\{[^{}]*\b(?:createRequire|default|Module)\b[^{}]*\}\s*)\bfrom\s*["'](?:node:)?module["']/.test(
			text,
		) ||
		// The name of a member can be a string.
		/(["'`])createRequire\1/.test(text) ||
		(/createRequire/.test(source) && quotedRegexPattern.test(source));
	const alias = new RegExp(
		String.raw`(?<!\bexport\s+)\bconst\s+([\w$]+)${type}${gap}=${gap}(?:[\w$]+${gap}\.${gap})*$`,
	);

	for (let known = -1; known !== creators.size;) {
		known = creators.size;

		for (const word of new Set(["createRequire", ...creators]))
			for (const place of placesOf(word)) {
				const { after, before, index } = place;
				const isMember = /(?:^|[^.])\.\s*$/.test(before);

				if (
					listed.has(index) ||
					// A property with the new name of the function is another value.
					(isMember && word !== "createRequire") ||
					(!creators.has(word) &&
						(isLocal ||
							// A pattern can give the name another value in a part of the module.
							(isImported &&
								!isMember &&
								(/^\s*(?:\?\.\s*)?\(/.test(after)
									? !opensBlock(index + word.length + after.search(/\S/))
									: /\bexport\s*\{[^{}]*$/.test(before) ||
										isReadAt(word, place))))) ||
					/\bconst\s+$/.test(before) ||
					ownCall.test(after)
				)
					continue;

				const renamed = new RegExp(`^${end}`).test(after)
					? alias.exec(before)?.[1]
					: undefined;

				if (renamed === undefined) startsElsewhere = true;
				else creators.add(renamed);
			}
	}

	return {
		/** A pattern for the calls that make a loader that starts at the module. */
		own: String.raw`(?:(?<![\w$])[\w$]+${gap}\.${gap})*(?<![\w$])(?:${escaped(new Set(["createRequire", ...creators]))})${gap}${location}`,
		startsElsewhere,
	};
};
