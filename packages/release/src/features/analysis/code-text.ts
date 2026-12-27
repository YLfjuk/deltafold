import { unescaped } from "./mentions.ts";

export const gap = String.raw`\s*`;
export const name = String.raw`(?<![.\w$])([\w$]+)`;
export const type = String.raw`(?:${gap}:[^;=\n]+)?`;
/** Types after a value. Any other type could end in more of the expression. */
export const cast = String.raw`(?:\s+(?:as|satisfies)\s+[\w$.]+(?:\s*\[\s*\])*)*`;
export const skippedPattern =
	/"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const ambientPattern = /\bdeclare\s+(?:const|let|var|function)\s[^;\n]*/g;

export const escaped = (names: Iterable<string>) =>
	[...names].map((entry) => entry.replaceAll("$", String.raw`\$`)).join("|");

type Token = {
	/** A regular expression counts as a value without its text. */
	readonly kind: "word" | "string" | "template" | "regex" | "mark";
	readonly text: string;
	/** Whether a statement can end before the token, because the next line starts there. */
	readonly endsStatement: boolean;
};

const spacePattern = /(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)+/y;
const tokenPattern =
	/([\p{ID_Continue}$\u200c\u200d]+)|("(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|\.{3}|=>|[=!]==?|\?\.(?!\d)|\?\?=?|&&=?|\|\|=?|\+\+|--|[-+*/%&|^]=|[^"'`\\]/uy;
const templatePattern = /(?:\\[\s\S]|\$(?!\{)|[^`\\$])*(?:`|\$\{)/y;
const regexPattern = /\/(?:\\.|\[(?:\\.|[^[\]\\\n])*\]|[^/\\[\n])+\/[\p{ID_Continue}$]*/uy;
/** Words that a value follows. */
const operatorPattern =
	/^(?:await|break|case|continue|debugger|default|delete|do|else|extends|in|instanceof|new|of|return|throw|typeof|void|yield)$/;
/** Words among them that can also be names. */
const contextualPattern = /^(?:await|of|yield)$/;
const headPattern = /^(?:for|if|while|with)$/;

const matchAt = (pattern: RegExp, text: string, index: number) => {
	pattern.lastIndex = index;

	return pattern.exec(text);
};

/**
 * Splits a module into tokens, without its comments. It gives `undefined` when only a parser
 * could tell code from other text, such as in JSX, or for a slash that could divide or start a
 * regular expression.
 */
export const tokensOf = (source: string): ReadonlyArray<Token> | undefined => {
	const text = source.replace(/^\uFEFF?#!.*/, "").replace(/\r\n?|[\u2028\u2029]/g, "\n");

	if (/<!--|-->/.test(text)) return undefined;

	const tokens: Array<Token> = [];
	/** For each open mark, whether an expression can start after the closing one. */
	const open: Array<{ readonly mark: string; readonly isHead: boolean }> = [];
	/** What comes before the next token: a value, an operator, or something that can be both. */
	let before: "value" | "operator" | "either" = "operator";
	let index = 0;

	while (index < text.length) {
		const space = matchAt(spacePattern, text, index)?.[0] ?? "";
		index += space.length;

		if (index === text.length) break;

		const previous = tokens.at(-1);
		const isMember = previous?.text === "." || previous?.text === "?.";
		const character = text[index] ?? "";
		const add = (kind: Token["kind"], part: string) => {
			tokens.push({
				kind,
				text: part,
				endsStatement:
					space.includes("\n") &&
					before !== "operator" &&
					(kind === "string" ||
						(kind === "word" && !/^(?:as|in|instanceof|satisfies)$/.test(part))),
			});
			index += part.length;
		};

		if (character === "`" || (character === "}" && open.at(-1)?.mark === "${")) {
			const part = matchAt(templatePattern, text, index + 1)?.[0];

			if (part === undefined) return undefined;

			if (character === "}") open.pop();

			add("template", `${character}${part}`);

			if (part.endsWith("${")) open.push({ mark: "${", isHead: false });

			before = part.endsWith("${") ? "operator" : "value";
			continue;
		}

		if (character === "/" && before === "operator") {
			const regex = matchAt(regexPattern, text, index)?.[0];

			if (regex === undefined) return undefined;

			add("regex", regex);
			before = "value";
			continue;
		}

		// Without another slash on the line, it can only divide.
		if (
			character === "/" &&
			before === "either" &&
			matchAt(/\/[^\n]*\//y, text, index) !== null
		)
			return undefined;

		// A type or an element can start here, and an element has text of its own.
		if (
			character === "<" &&
			(before === "operator" ||
				(before === "either" && contextualPattern.test(previous?.text ?? "")))
		)
			return undefined;

		const match = matchAt(tokenPattern, text, index);

		if (match === null) return undefined;

		const [part, word, string] = match;

		// `value!` keeps the value.
		if (part === "!" && before === "value" && !space.includes("\n")) {
			index++;
			continue;
		}

		add(word === undefined ? (string === undefined ? "mark" : "string") : "word", part);

		if (word !== undefined)
			before =
				isMember || !operatorPattern.test(word)
					? "value"
					: contextualPattern.test(word)
						? "either"
						: "operator";
		else if (string !== undefined) before = "value";
		else if (/^[([{]$/.test(part)) {
			const second = tokens.at(-3)?.text ?? "";
			const isHead =
				part === "(" &&
				previous?.kind === "word" &&
				(previous.text === "await"
					? second === "for"
					: headPattern.test(previous.text) && !/[.#]$/.test(second));
			open.push({ mark: part, isHead });
			before = "operator";
		} else if (/^[)\]}]$/.test(part)) {
			const isHead = open.pop()?.isHead === true;
			before = part === "}" ? "either" : isHead ? "operator" : "value";
		} else before = /^(?:\+\+|--|>)$/.test(part) ? "either" : "operator";
	}

	return open.length > 0 ? undefined : tokens;
};

/** A string with the characters that its escapes stand for. A tag gets the escapes themselves. */
const plainString = (part: string, isTagged: boolean) => {
	const plain = part.includes("\\") ? unescaped(part.slice(1, -1)) : "";

	return plain === "" || /["'`\n]|\\$|\$\{/.test(plain) || isTagged
		? part
		: `${part.slice(0, 1)}${plain}${part.slice(-1)}`;
};

/** Whether a token is a string without code in it. */
const isWholeString = ({ kind, text }: Token) =>
	kind === "string" || (kind === "template" && /^`[\s\S]*`$/.test(text));

/** Joins tokens with one space, except around a dot and in a template. */
const joined = (tokens: ReadonlyArray<Token>, textOf: (token: Token, index: number) => string) => {
	let text = "";

	for (const [index, token] of tokens.entries()) {
		const isJoined = [token, tokens[index - 1]].some((side) =>
			/^\??\.$/.test(side?.text ?? ""),
		);
		text += `${token.endsStatement ? " ;" : ""}${isJoined || text === "" ? "" : " "}${textOf(token, index)}`;
	}

	return text;
};

/**
 * The code of a module on one line, for patterns that must see every token. A semicolon stands
 * where a line ends a statement. A string keeps its text only when it is one word.
 */
export const codeOf = (tokens: ReadonlyArray<Token>) =>
	joined(tokens, (token) => {
		const { kind, text } = token;

		if (kind === "regex") return "/_/";

		if (!isWholeString(token))
			return kind === "template" ? text.replace(/^(.)[\s\S]*?(`|\$\{)$/, "$1$2") : text;

		const plain = unescaped(text.slice(1, -1));

		return /^[\w:]+$/.test(plain) ? `"${plain}"` : '"_"';
	})
		// The optional form of a call or a member reads the same.
		.replace(/\?\.(?=[([])/g, " ")
		.replaceAll("?.", ".");

/** The text of a module without comments, and with the characters that escapes stand for. */
const readTokens = (tokens: ReadonlyArray<Token>) =>
	joined(tokens, (token, index) => {
		if (token.kind === "regex") return "/_/";

		return isWholeString(token)
			? plainString(
					token.text,
					token.kind === "template" && /[\w$)\]]$/.test(tokens[index - 1]?.text ?? ""),
				)
			: token.text;
	});

/** The same for a module that `tokensOf` cannot read. The result can miss code. */
const readRoughly = (source: string) =>
	source
		.replace(/\r\n?|[\u2028\u2029]/g, "\n")
		.replace(skippedPattern, (part) =>
			part.startsWith("/") ? " " : plainString(part, part.startsWith("`")),
		);

/** Whether a template is in the code of another one, which `skippedPattern` cannot read. */
const nestsTemplates = (tokens: ReadonlyArray<Token>) => {
	let depth = 0;

	for (const { kind, text } of tokens) {
		if (kind !== "template") continue;

		if (text.startsWith("`") && depth > 0) return true;

		depth += (text.endsWith("${") ? 1 : 0) - (text.startsWith("}") ? 1 : 0);
	}

	return false;
};

/** The text of a module for patterns that read its strings, and whether it can miss code. */
export const readable = (source: string, tokens: ReadonlyArray<Token> | undefined) => ({
	isRough: tokens === undefined || nestsTemplates(tokens),
	text: (tokens === undefined ? readRoughly(source) : readTokens(tokens))
		.replace(ambientPattern, " ")
		// `load((path))` gives the same as `load(path)`.
		.replace(/\((\s*\([^()]*\)\s*)\)/g, (_, inner: string) => inner),
});
