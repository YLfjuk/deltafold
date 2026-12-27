import { codeOf, escaped, gap } from "./code-text.ts";
import type { tokensOf } from "./code-text.ts";
import { namesCreator } from "./mentions.ts";
import { harmlessMembers } from "./node-members.ts";

const node = '"(?:node:)?module"';
const url = '"(?:node:)?url"';
/** The start and the end of a statement, in the text that `codeOf` gives. */
const start = "(?<=^|[;{}] )";
const end = "(?= ;| \\}|$)";
const cast = String.raw`(?: (?:as|satisfies) [\w$.]+(?: \[ \])*)*`;
/** Members that hold the module again. */
const again = String.raw`(?:\.default|\.Module)*`;
const interop = String.raw`(?<![\w$.])_{1,2}(?:importDefault|importStar|toESM|interopRequire\w*)`;
const importPattern = (specifier: string) =>
	new RegExp(
		String.raw`${start}import (type (?!from ))?(?:([\w$]+) (?:, )?)?(?:(\{[^{}]*\}) |\* as ([\w$]+) )?(?:from )?${specifier}${end}`,
		"g",
	);
/** A statement that gives its whole value to one name or to a pattern. */
const statement = (keywords: string, value: string) =>
	new RegExp(
		String.raw`${start}(export )?(?:${keywords}) (?:([\w$]+)|(\{[^{}]*\}))(?: : [^;=,]+?)? = ${value}${cast}${end}`,
		"g",
	);
const wordOf = (words: Iterable<string>) =>
	String.raw`(?<![\w$.:"])(?:${escaped(words) || "(?!)"})(?![\w$])`;
/** Words that a parenthesis can follow without a call. */
const wordPattern =
	/(?<![\w$.])(?:await|case|catch|delete|do|else|extends|for|if|in|instanceof|new|of|return|switch|throw|typeof|void|while|with|yield) (?:\( )+$/;

/** The names that a list or a pattern binds, or `undefined` when it can take any member. */
const entriesOf = (list: string, separator: string) => {
	const entries: Array<{ readonly key: string; readonly renamed: string }> = [];

	for (const entry of list.slice(1, -1).trim().split(/ ?, ?/)) {
		if (entry === "") continue;

		const [key = "", renamed = key, ...others] = entry.split(separator);

		if (others.length > 0 || !/^[\w$]+$/.test(key) || !/^[\w$]+$/.test(renamed))
			return undefined;

		entries.push({ key, renamed });
	}

	return entries;
};

const has = (pattern: string, text: string) => new RegExp(pattern).test(text);

const single = (word: string | undefined, names: Set<string>, isPublic: boolean) => {
	if (word === undefined || isPublic) return false;

	names.add(word);

	return true;
};

/** A name can also be the parameter of a method with the name of the function. */
const callOf = (creator: string, location: string) =>
	String.raw`${creator} \( (?:\( ${location} \)|${location})(?: ,)? \)(?! (?:\{|=>|: [^;={]+ \{))`;

/** Whether the use of a value at a place of the code only reads it. */
const isReadAt = (code: string, index: number, word: string) => {
	const before = code.slice(Math.max(0, index - 200), index);
	const after = code.slice(index + word.length);

	return (
		/^(?:\.[\w$]| (?:[=!]==?|\+|&&|\|\||\?\??) )/.test(after) ||
		/ [=!]==? $/.test(before) ||
		(before.endsWith("${ ") && after.startsWith(" }")) ||
		(/(?: =|(?<![\w$.])return) $/.test(before) && new RegExp(`^${cast}${end}`).test(after)) ||
		// A parameter looks the same as an argument until the parenthesis closes. The name of a
		// meta property cannot be one.
		(new RegExp(
			String.raw`^${cast}(?: \))+(?! (?:=>|[^\s\w=!<>]{0,2}=(?!=)|[{:]|\+\+|--))`,
		).test(after) &&
			(before.endsWith(" , ") ||
				(/[\w$)\]] (?:\( )+$/.test(before) && !wordPattern.test(before)))) ||
		(/^ , (?:"|\) )/.test(after) &&
			/[\w$)\]] (?:\( )+$/.test(before) &&
			!wordPattern.test(before))
	);
};

/**
 * Finds the loaders that a module makes with the `createRequire` of Node, for a module that no
 * project includes. It accepts only a few whole forms, and removes each from the code: an
 * import or a load of `node:module`, another name for the module, for the function, or for the
 * location of the module, and a call of the function with that location. When what remains can
 * still use the function, a loader can start elsewhere.
 */
export const ownCreationsIn = (source: string, tokens: ReturnType<typeof tokensOf>) => {
	if (!namesCreator(source)) return { own: "(?!)", startsElsewhere: false };

	const code = tokens === undefined ? "" : codeOf(tokens);
	const placesOf = (pattern: string) =>
		Array.from(code.matchAll(new RegExp(pattern, "g")), ({ 0: found, index }) => ({
			after: code.slice(index + found.length),
			before: code.slice(Math.max(0, index - 200), index),
			found,
			index,
		}));
	/** Whether nothing gives `require` or `getBuiltinModule` another value than that of Node. */
	const isRequireKept = placesOf(wordOf(["require"])).every(
		({ after, before }) =>
			(/^(?: \(|\.)/.test(after) && !/\bfunction (?:\* )?$/.test(before)) ||
			/\btypeof $/.test(before) ||
			(/\bconst $/.test(before) && /^ = [\w$.]*createRequire \( /.test(after)),
	);
	const isGetterKept =
		!code.includes("getBuiltinModule") ||
		(placesOf(String.raw`(?<![\w$])getBuiltinModule(?![\w$])`).every(
			({ after, before }) =>
				/(?<![\w$.])process\.$/.test(before) &&
				(after.startsWith(" ( ") || /\btypeof process\.$/.test(before)),
		) &&
			placesOf(wordOf(["process"])).every(
				({ after, before, index }) =>
					/\btypeof $/.test(before) ||
					(before.endsWith("import ") && /^ from "(?:node:)?process"/.test(after)) ||
					isReadAt(code, index, "process"),
			));

	const load = (specifier: string) => {
		const argument = String.raw`\( ${specifier}(?: ,)? \)`;
		const direct = [
			...(isRequireKept ? ["require"] : []),
			...(isGetterKept ? [String.raw`process\.getBuiltinModule`] : []),
		];
		const call = String.raw`(?<![\w$.])(?:${direct.join("|") || "(?!)"}) ${argument}`;
		const later = String.raw`(?<![\w$.])await import ${argument}`;

		return String.raw`(?:${call}|${later}|(?<![\w$)\]] )\( ${later} \)|${interop} \( ${call}(?: , \d+)? \))`;
	};

	const namespaces = new Set<string>();
	const creators = new Set<string>();
	/** Names of the functions of `node:url`, with their own names. */
	const converters = new Map<string, string>();
	let rest = code;

	/** Removes each match that a function accepts. It can look behind a match in the whole text. */
	const remove = (
		pattern: RegExp,
		accepts: (groups: ReadonlyArray<string | undefined>) => boolean,
	) => {
		rest = rest.replace(pattern, (found, ...groups: ReadonlyArray<string | undefined>) =>
			accepts(groups) ? "" : found,
		);
	};

	/** Binds the names of a pattern or a list of `node:module`, when they can only be its own. */
	const bind = (list: string, separator: string, isPublic: boolean) => {
		const entries = entriesOf(list, separator);
		const held = entries?.filter(({ key }) => /^(?:createRequire|default|Module)$/.test(key));

		if (held === undefined || (isPublic && held.length > 0)) return false;

		for (const { key, renamed } of held)
			(key === "createRequire" ? creators : namespaces).add(renamed);

		return true;
	};

	remove(importPattern(node), ([typeOnly, word, list, all]) => {
		if (typeOnly !== undefined) return true;

		for (const found of [word, all]) if (found !== undefined) namespaces.add(found);

		return list === undefined || bind(list, " as ", false);
	});
	remove(
		new RegExp(String.raw`${start}export (\{[^{}]*\}) from ${node}${end}`, "g"),
		([list = ""]) => bind(list, " as ", true),
	);

	const convert = (list: string | undefined, separator: string) => {
		const entries = list === undefined ? undefined : entriesOf(list, separator);

		for (const { key, renamed } of entries ?? []) converters.set(renamed, key);

		return entries !== undefined;
	};

	// Code can change a member of the whole module, so only a list counts.
	remove(
		importPattern(url),
		([, word, list, all]) => word === undefined && all === undefined && convert(list, " as "),
	);
	remove(statement("const", load(url)), ([, , list]) => convert(list, " : "));

	if (has(url, rest)) converters.clear();

	const spaceOf = () => `(?:${load(node)}|${wordOf(namespaces)})${again}`;
	const creatorOf = () =>
		String.raw`(?:${wordOf(creators)}|${spaceOf()}\.createRequire(?![\w$]))`;

	for (let known = -1; known !== namespaces.size + creators.size;) {
		known = namespaces.size + creators.size;
		remove(statement("const|let|var|import", spaceOf()), ([isPublic, word, list]) =>
			list === undefined
				? single(word, namespaces, isPublic !== undefined)
				: bind(list, " : ", isPublic !== undefined),
		);
		remove(statement("const", creatorOf()), ([isPublic, word]) =>
			single(word, creators, isPublic !== undefined),
		);
	}

	const isMetaKept = placesOf(String.raw`(?<![\w$.])import\.meta(?:\.[\w$]+)?(?![\w$])`).every(
		({ after, before, found, index }) =>
			found === "import.meta"
				? before.endsWith("} = ") && has(`^${end}`, after)
				: !/\.(?:filename|url)$/.test(found) || isReadAt(code, index, found),
	);
	const urls = new Set<string>();
	/** Names of `URL` objects, which other code could change. */
	const objects = new Set<string>();
	const paths = new Set<string>();

	/** Whether every use of a name but the statement that declares it only reads the value. */
	const isOnlyRead = (word: string, declarations: number) => {
		const others = placesOf(wordOf([word])).filter(({ index }) => !isReadAt(code, index, word));

		return (
			others.length === declarations &&
			others.every(({ before }) => /\b(?:const|let|var) $/.test(before))
		);
	};

	/** A call of a function of `node:url` that nothing in the module replaces. */
	const converted = (key: string, location: string) => {
		const names = [...converters].flatMap(([word, original]) =>
			original === key &&
			placesOf(wordOf([word])).every(
				({ after, before }) =>
					(after.startsWith(" ( ") && !/\bfunction (?:\* )?$/.test(before)) ||
					(/(?:[{,]|(?: as| :)) $/.test(before) &&
						/^[^{}()]*\} (?:from|= (?:await import|require|process)) ?/.test(after)),
			)
				? [word]
				: [],
		);

		return String.raw`${wordOf(names)} \( ${location}(?: ,)? \)`;
	};

	if (isOnlyRead("__filename", 0)) paths.add("__filename");

	const meta = (member: string) => (isMetaKept ? String.raw`import\.meta\.${member}` : "(?!)");
	const urlOf = () => `(?:${meta("url")}|${wordOf(urls)})(?![\\w$.])`;
	const simplePathOf = () => `(?:${meta("filename")}|${wordOf(paths)})(?![\\w$.])`;
	const pathOf = () => `(?:${simplePathOf()}|${converted("fileURLToPath", urlOf())})`;
	const newObject = () => converted("pathToFileURL", simplePathOf());
	const locationOf = () => `(?:${urlOf()}|${pathOf()}|${newObject()}|${wordOf(objects)})`;

	for (let known = -1; known !== urls.size + objects.size + paths.size;) {
		known = urls.size + objects.size + paths.size;

		for (const [locations, value] of [
			[urls, urlOf()],
			[paths, pathOf()],
			[objects, newObject()],
		] as const)
			for (const [, isPublic, word] of code.matchAll(statement("const|let|var", value))) {
				if (word === undefined) continue;

				const isKept =
					locations === objects
						? isPublic === undefined &&
							placesOf(wordOf([word])).length ===
								1 + placesOf(callOf(creatorOf(), wordOf([word]))).length
						: isOnlyRead(word, 1);

				if (isKept) locations.add(word);
			}
	}

	let isMade = false;
	rest = rest.replace(new RegExp(callOf(creatorOf(), locationOf()), "g"), () => {
		isMade = true;

		return "own";
	});
	rest = rest.replace(
		new RegExp(String.raw`${spaceOf()}\.(?:${[...harmlessMembers].join("|")})(?![\w$])`, "g"),
		"member",
	);
	rest = rest.replace(new RegExp(`${start}${load(node)}${end}`, "g"), "");

	/** Whether the module loads anything but fixed strings, which could be `node:module` too. */
	const isOpen =
		isMade ||
		/getBuiltinModule|(?<![\w$])require(?![\w$])(?! \( "[\w:]*" (?:,|\))|\.(?:cache|extensions|main|resolve)\b)|(?<![\w$.])import \( (?!"[\w:]*" (?:,|\)))/.test(
			rest,
		);
	const comparison = String.raw`(?: [=!]==?|\bcase) ${node}|${node} [=!]==? |\btypeof import \( ${node} \)`;
	const leftover = rest.replace(new RegExp(comparison, "g"), "");

	return {
		/** A pattern for the calls that make a loader that starts at the module. */
		own: String.raw`(?:(?<![\w$])[\w$]+\.)*(?<![\w$])(?:${escaped(new Set(["createRequire", ...creators]))})${gap}(?:\?\.)?${gap}\((?: \()? (?:${locationOf()})(?: \))?(?: ,)? \)`,
		startsElsewhere:
			tokens === undefined ||
			has(wordOf([...creators, ...namespaces]), rest) ||
			/(?<![\w$.])module\.constructor(?![\w$])/.test(rest) ||
			has(
				String.raw`(?:(?:import|require|getBuiltinModule|\]) \(|from|import) ${node}`,
				leftover,
			) ||
			(isOpen && has(node, leftover)) ||
			// Without a trace of the module, the name belongs to other code.
			(rest.includes("createRequire") && (isOpen || has(node, code))),
	};
};
