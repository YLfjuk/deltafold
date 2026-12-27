import { cast, end, gap, placesIn, skippedPattern, type } from "./code-text.ts";
import { loadsValues } from "./mentions.ts";

const specifierPattern = /^(["'`])(?:node:)?module\1$/;
/** An import before its specifier. */
const importPattern =
	/\bimport\s+(type\s+(?!from\b|,))?(?:([\w$]+)\s*(?:,\s*)?)?(?:(\{[^{}]*\})|\*\s*as\s+([\w$]+))?\s*from\s*$/;
/** A call that loads its first argument, before the argument. */
const loadPattern =
	/(\(\s*)?(\bawait\s+)?(?:(?<![.\w$])(import|require)|((?:[\w$]+\s*\.\s*)*)(getBuiltinModule|require))\s*(?:\?\.\s*)?\(\s*$/;
/** Members that hold the module again. */
const repeatPattern = /^(?:\s*!?\s*(?:\?\.|\.)\s*(?:default|Module)(?![\w$]))*/;
/** A member under a fixed name. A promise gives the module to another function. */
const memberPattern = /^\s*!?\s*(?:\?\.|\.)\s*(?!(?:catch|finally|then)\b)[\w$]+/;
const interopPattern =
	/(?<![.\w$])_{1,2}(?:importDefault|importStar|toESM|interopRequire\w*)\s*\(\s*$/;
const holderPattern = new RegExp(
	String.raw`(\bexport\s+)?\b(?:const|let|var|import)\s*(?:(?<=\s)([\w$]+)|(\{[^{}]*\}))${type}${gap}=${gap}$`,
);
const wholePattern = new RegExp(`^${cast}(?=${end})`);

/** The new names of the module in a pattern, or `undefined` when it can take any member. */
const repeatsIn = (pattern: string, separator: RegExp) => {
	const names: Array<string> = [];

	for (const entry of pattern.slice(1, -1).split(",")) {
		const [key = "", renamed = key, ...others] = entry
			.trim()
			.replace(/^type\s+(?!as\b)/, "")
			.split(separator);

		if (others.length > 0 || !/^[\w$]*$/.test(`${key}${renamed}`)) return undefined;

		if (key === "default" || key === "Module") names.push(renamed);
	}

	return names;
};

/**
 * Whether a module that no project includes can read a member of `node:module` that its text
 * does not name, which could be `createRequire`. Every place that names the module, and every
 * use of a name for it, must have one of a few spellings. `masked` is `text` with strings that
 * have no contents, and each option says whether only Node gives the function.
 */
export const opensNodeModuleIn = (
	source: string,
	text: string,
	masked: string,
	{
		isGetterKept,
		isRequireKept,
	}: { readonly isGetterKept: boolean; readonly isRequireKept: boolean },
) => {
	const names = new Set<string>();

	/** Whether the text around a value with the module only reads fixed members of it. */
	const isRead = (before: string, after: string) => {
		const rest = after.slice(repeatPattern.exec(after)?.[0].length ?? 0);

		if (memberPattern.test(rest) || (/\bnew\s+$/.test(before) && /^\s*[(;]/.test(rest)))
			return true;

		if (!wholePattern.test(rest)) return false;

		const [holder, exported, single, pattern] = holderPattern.exec(before) ?? [];

		// Without a holder, the value can only be a statement of its own. After a line break or a
		// brace, it can still be a part of a call or an object.
		if (holder === undefined) return /(?:^|;)\s*$/.test(before);

		const held = pattern === undefined ? [single ?? ""] : repeatsIn(pattern, /\s*:\s*/);

		for (const found of held ?? []) names.add(found);

		return held !== undefined && (exported === undefined || held.length === 0);
	};

	/** Whether the place of the name of the module shows each member that the module reads. */
	const isProven = (index: number, part: string) => {
		const before = masked.slice(Math.max(0, index - 2000), index);
		const after = masked.slice(index + part.length);

		if (
			/\bimport\s*$|\btypeof\s+import\s*\(\s*$|\bexport\s*(?:type\s*)?\{[^{}"]*\}\s*from\s*$/.test(
				before,
			)
		)
			return true;

		const imported = importPattern.exec(before);

		if (imported !== null) {
			const [, typeOnly, single, list = "{}", all] = imported;
			const listed = repeatsIn(list, /\s+as\s+/);

			if (typeOnly === undefined)
				for (const found of [single, all, ...(listed ?? [])])
					if (found !== undefined) names.add(found);

			return listed !== undefined;
		}

		const load = loadPattern.exec(before);
		const close = /^\s*,?\s*\)/.exec(after)?.[0].length;

		if (load !== null) {
			const [whole, group, awaited, direct, owner = "", method] = load;
			const isKept =
				direct === "import"
					? awaited !== undefined
					: direct === "require" ||
						  (method === "require" && /^module\s*\.\s*$/.test(owner))
						? isRequireKept
						: method === "getBuiltinModule" && isGetterKept;

			if (!isKept || close === undefined) return false;

			const start = before.slice(0, -whole.length);
			const rest = after.slice(close);

			// The parenthesis is around the load, or belongs to a call that keeps the module.
			const isInterop = interopPattern.test(`${start}(`);
			const outer = (isInterop ? /^\s*(?:,\s*\d+\s*)?\)/ : /^\s*\)/).exec(rest)?.[0].length;

			if (group === undefined || outer === undefined)
				return isRead(`${start}${group ?? ""}`, rest);

			return (
				(isInterop || /(?:^|[^\w$)\]\s])\s*$|\breturn\s*$/.test(start)) &&
				isRead(isInterop ? start.replace(/[\w$]+\s*$/, "") : start, rest.slice(outer))
			);
		}

		return (
			/(?:[=!]==?|\bcase)\s*$/.test(before) ||
			/^\s*[=!]==/.test(after) ||
			// The `type` of a package can be the same word.
			(!part.includes(":") && /[{,]\s*(?:[\w$]+|"_*")\s*:\s*$/.test(before)) ||
			// Any other member can be `getBuiltinModule`.
			(!/\]\s*(?:\?\.\s*)?\(\s*$/.test(before) && !loadsValues(source))
		);
	};

	let isNamed = false;

	for (const { 0: part, index } of text.matchAll(skippedPattern)) {
		// This reading takes a template with code in it for one string.
		if (part.includes("${") && /(["'`])(?:node:)?module\1/.test(part.slice(1, -1))) return true;

		if (!specifierPattern.test(part)) continue;

		isNamed = true;

		if (!isProven(index, part)) return true;
	}

	if (isNamed && !isGetterKept) return true;

	// A use can give the module another name, which the set then has too.
	for (const word of names)
		for (const { after, before } of placesIn(masked, word))
			if (!(
				// The member of another value, or where the module gets the name.
				/(?:^|[^.])\.\s*$|\b(?:const|let|var|typeof)\s+$|\bimport\s+(?:[\w$]+\s*,\s*)?(?:\*\s*as\s+)?$/.test(
					before,
				) ||
				(/[{,]\s*(?:[\w$]+\s*(?::|\bas\b)\s*)?$/.test(before) &&
					/^\s*(?:[,}:]|as\b)/.test(after) &&
					/^[^{}()=]*\}\s*(?:=(?![=>])|from\b)/.test(after)) ||
				isRead(before, after)
			))
				return true;

	return false;
};
