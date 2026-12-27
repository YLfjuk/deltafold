import { unescaped } from "./mentions.ts";

export const gap = String.raw`\s*`;
export const name = String.raw`(?<![.\w$])([\w$]+)`;
export const type = String.raw`(?:${gap}:[^;=\n]+)?`;
/** Types after a value. Any other type could end in more of the expression. */
export const cast = String.raw`(?:\s+(?:as|satisfies)\s+[\w$.]+(?:<[\w$.,\s]*>)?(?:\[\])*)*`;
export const skippedPattern =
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

const tokenPattern =
	/\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|[\w$\u0080-\uffff]+|[\s\S]/y;
const regexPattern = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\//y;
/** Words after which a slash starts a regular expression, and does not divide. */
const operatorPattern =
	/^(?:await|case|delete|do|else|in|instanceof|new|of|return|throw|typeof|void|yield)$/;

/** Whether code in a template goes on after the first backtick in it. */
const isCutOff = (template: string) => {
	let rest = template;

	for (let previous = ""; previous !== rest;) {
		previous = rest;
		rest = rest.replace(/\{[^{}]*\}/g, "");
	}

	return rest.includes("${");
};

/**
 * Whether `skippedPattern` could take code of a module for a string or a comment. That happens
 * after a regular expression with a quote or a comment sign, and in a template in a template.
 */
export const isAmbiguous = (source: string) => {
	const text = source.replace(/^#!.*/, "").replaceAll("\r\n", "\n");
	let previous = "";

	for (let index = 0; index < text.length;) {
		if (text[index] === "/" && !/[/*]/.test(text[index + 1] ?? "")) {
			const isValue =
				/[\w$\u0080-\uffff\]"'`]$/.test(previous) && !operatorPattern.test(previous);
			regexPattern.lastIndex = index;
			const [regex] = (isValue ? null : regexPattern.exec(text)) ?? [];

			// After `)` or `}`, only what surrounds them tells a division from an expression.
			if (regex === undefined && !isValue && !/[)}]/.test(previous)) return true;

			if (regex !== undefined) {
				index += regex.length;

				if (/["'`]|\/[/*]/.test(`${regex}${text[index] ?? ""}`)) return true;

				previous = "]";
				continue;
			}
		}

		tokenPattern.lastIndex = index;
		const [token = ""] = tokenPattern.exec(text) ?? [];

		if (/^["'`]$/.test(token) || (token.startsWith("`") && isCutOff(token))) return true;

		if (!/^(?:\s|\/[/*])/.test(token)) previous = token;

		index += token.length;
	}

	return false;
};

/** The places of a name in a text whose strings have no contents. */
export const placesIn = (masked: string, word: string) =>
	Array.from(
		masked.matchAll(new RegExp(String.raw`(?<![\w$])${escaped([word])}(?![\w$])`, "g")),
		({ index }) => ({
			index,
			before: masked.slice(Math.max(0, index - 200), index),
			after: masked.slice(index + word.length),
		}),
	);

/** The end of a statement. A line that starts like one of these continues the value. */
export const end = String.raw`[ \t]*(?:;|$|\n\s*(?!(?:in|instanceof)\b|[\s.?+*/%&|^!<=>,([\x60-]))`;

/** Reads the parentheses of a text whose strings have no contents. */
export const parenthesesOf = (masked: string) => {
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

	return {
		opensBlock,
		/** Whether the value that ends at a comma or a parenthesis is an argument. */
		isArgument: (at: number) => {
			const start = around.get(at) ?? -1;
			const callee = masked.slice(Math.max(0, start - 200), Math.max(0, start));

			return (
				masked[start] === "(" &&
				/[\w$)\]]\s*(?:\?\.\s*)?$/.test(callee) &&
				// After a condition, as in `if (a) (b) = c`, a parenthesis only groups what is in it.
				!/^\s*(?:[^\s\w;,)\]}=]{0,3}=(?![=>])|\+\+|--)/.test(
					masked.slice((pairs.get(start) ?? masked.length) + 1),
				) &&
				// So does one after these words.
				!/(?<![\w$.])(?:await|case|delete|do|else|extends|in|instanceof|of|return|throw|typeof|void|yield)\s*$/.test(
					callee,
				) &&
				!opensBlock(start)
			);
		},
	};
};
