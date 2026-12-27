import {
	cast,
	end,
	escaped,
	gap,
	isAmbiguous,
	parenthesesOf,
	placesIn,
	skippedPattern,
	type,
} from "./code-text.ts";
import { namesCreator } from "./mentions.ts";
import { opensNodeModuleIn } from "./node-module-in-text.ts";

const isNodeModule = (specifier: string) => /^(?:node:)?module$/.test(specifier);

/** The names in a list of an import or a pattern, with the names that the module gives them. */
const entriesOf = (list: string) =>
	Array.from(
		list.matchAll(/(?<![.\w$"'])([\w$]+)(?:\s*(?::|\bas\b)\s*([\w$]+))?(?=\s*[,}])/g),
		({ 1: key = "", 2: renamed = key, index }) => ({ index, key, renamed }),
	);

const oneOf = (words: Iterable<string>) => `(?<![.\\w$])(?:${escaped(words) || "(?!)"})(?![\\w$])`;

/** A pattern for what follows a constant that is another name for the function. */
const isAliasOf = (words: Iterable<string>) =>
	new RegExp(
		String.raw`^${type}${gap}=${gap}(?:[\w$]+${gap}\.${gap})*(?:${escaped(new Set(["createRequire", ...words]))})${end}`,
	);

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
	const { isArgument, opensBlock } = parenthesesOf(masked);
	const placesOf = (word: string) => placesIn(masked, word);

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
			(/(?:[^=!<>+|&?]=|\breturn)\s*$/.test(before) &&
				new RegExp(`^${cast}${end}`).test(after))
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

	/**
	 * Whether every use of `import.meta` only reads it. Another member than these cannot change
	 * the location.
	 */
	const isMetaKept = Array.from(
		masked.matchAll(/\bimport\s*\.\s*meta(?![\w$])(?:\s*\??\.\s*([\w$]+))?/g),
	).every(({ 0: whole, 1: member, index }) => {
		const before = masked.slice(Math.max(0, index - 200), index);
		const after = masked.slice(index + whole.length);

		return member === undefined
			? /\}\s*=\s*$/.test(before) && new RegExp(`^${end}`).test(after)
			: !["filename", "url"].includes(member) || isReadAt(whole, { after, before, index });
	});

	/** Whether each use of `require` calls it, so that nothing gives the name another value. */
	const isRequireKept = placesOf("require").every((place) => {
		const { after, before, index } = place;
		const start = index + "require".length + after.search(/\S|$/);

		return (
			/(?:^|[^.])\.\s*$|\btypeof\s+$/.test(before) ||
			(masked[start] === "("
				? !opensBlock(start) && !/\bfunction\s*\*?\s*$/.test(before)
				: isReadAt("require", place) ||
					(/\bconst\s+$/.test(before) &&
						/^\s*=\s*(?:[\w$]+\s*\.\s*)*createRequire\s*\(/.test(after)))
		);
	});
	/** Whether each `process.getBuiltinModule` is a call of the function of Node. */
	const isGetterKept =
		!/getBuiltinModule/.test(text) ||
		(placesOf("getBuiltinModule").every(
			({ after, before }) =>
				/(?<![.\w$])process\s*\.\s*$/.test(before) &&
				(/^\s*\(/.test(after) || /\btypeof\s+process\s*\.\s*$/.test(before)),
		) &&
			placesOf("process").every(
				(place) =>
					/(?:^|[^.])\.\s*$|\btypeof\s+$|\bimport\s+$/.test(place.before) ||
					isReadAt("process", place),
			) &&
			!/(["'`])getBuiltinModule\1/.test(text) &&
			!/\bimport\s+process\s+from(?!\s*["'](?:node:)?process["'])/.test(text));
	/** The end of a call that gives a pattern its whole value, and not only a part of it. */
	const callEnd = new RegExp(String.raw`^\s*,?\s*\)${cast}(?=${end})`);
	const lists = Array.from(
		text.matchAll(
			/(\bexport\s*)?(\bimport\s*(?:[\w$]+\s*,\s*)?|\bconst\s*)(\{[^{}]*\})\s*(?:from\s*|=\s*(?:await\s+)?(import|require|process\s*\.\s*getBuiltinModule)\s*\(\s*)(["'`])([^"'`\n]*)\5(?=\s*(?:[;),]|with\b|$)|[ \t]*\n)|(\bexport\s*)?(\bconst\s*)(\{[^{}]*\})\s*=\s*[\w$.]+(?=[ \t]*(?:;|\n|$))/g,
		),
		({
			0: whole,
			1: exported,
			2: first,
			3: from,
			4: loader,
			6: specifier,
			7: alsoExported,
			8: second,
			9: other,
			index,
		}) => {
			const start = `${exported ?? alsoExported ?? ""}${first ?? second ?? ""}`;
			const list = from ?? other ?? "";
			const isKnown =
				loader === undefined ||
				((loader === "import" || (loader === "require" ? isRequireKept : isGetterKept)) &&
					callEnd.test(text.slice(index + whole.length)));

			return {
				isExported: (exported ?? alsoExported) !== undefined,
				specifier,
				entries: isKnown
					? entriesOf(list).map((entry) => ({
							...entry,
							index: index + whole.indexOf(list, start.length) + entry.index,
						}))
					: [],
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
		return `(?:${metaOf("filename")}|${oneOf(paths)}|${converted("fileURLToPath", urlOf())})`;
	};
	/** Whether the name `createRequire` can stand for the function of another module. */
	const hasOtherCreator = lists.some(
		({ entries, specifier }) =>
			specifier !== undefined &&
			!isNodeModule(specifier) &&
			entries.some(({ renamed }) => renamed === "createRequire"),
	);
	/** Whether nothing but `createRequire` gets a name, so that no code can change its value. */
	const isOnlyPassed = (word: string, declaration: number) =>
		!hasOtherCreator &&
		!/\bexport\s+(?:const|let|var)\s+$/.test(masked.slice(0, declaration)) &&
		placesOf(word).every(
			({ after, before, index }) =>
				index === declaration ||
				(/(?<![.\w$])createRequire\s*\(\s*$/.test(before) && /^\s*,?\s*\)/.test(after)),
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
					String.raw`\b(?:const|let|var)\s+([\w$]+)${type}${gap}=${gap}${pattern}${cast}(?=${end})`,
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
		// This reading does not follow escapes in names, and can miss code in what looks like text.
		(namesCreator(source) && (/\\u/.test(masked) || isAmbiguous(source))) ||
		opensNodeModuleIn(source, text, masked, { isGetterKept, isRequireKept });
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
					(/\bconst\s+$/.test(before) && isAliasOf(creators).test(after)) ||
					(ownCall.test(after) && !/\bfunction\b\s*\*?\s*$/.test(before))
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
