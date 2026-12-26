type Range = { readonly start: number; readonly end: number };

/**
 * After one of these, a slash starts a regular expression. Words that can also be names, such
 * as `of`, and property names are left out.
 */
const beforeRegex =
	/(?:[(,=:[&|?;{*%^~]|(?<!\+)\+|=>|(?<![\w$.#])(?:return|typeof|case|in|do|else|void|delete|throw))$/;
/** After one of these, a slash divides. */
const beforeDivision =
	/(?:[\]"'`]|(?<![\w$])(?!(?:of|await|yield|instanceof|new|extends)$)[\w$]+)$/;
/** Text between two slashes that means something else when the slashes divide. */
const hazard = /["'`{}]|\/[*/]/;

const slashMeaning = (before: string): "regex" | "division" | "unclear" => {
	const text = before.trimEnd().slice(-40);

	if (beforeRegex.test(text)) return "regex";

	return beforeDivision.test(text) ? "division" : "unclear";
};

/** The end of a string or regular expression that starts at `start`, or `undefined`. */
const closeOnLine = (text: string, start: number, close: string): number | undefined => {
	let inClass = false;

	for (let index = start + 1; index < text.length; index++) {
		const char = text[index];

		// A backslash continues a string on the next line, and that line break can be CRLF.
		if (char === "\\") index += text.startsWith("\r\n", index + 1) ? 2 : 1;
		else if (char === "\n") return undefined;
		else if (close === "/" && char === "[") inClass = true;
		else if (close === "/" && char === "]") inClass = false;
		else if (char === close && !inClass) return index;
	}

	return undefined;
};

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const countOf = (text: string, pattern: string) =>
	[...text.matchAll(new RegExp(pattern, "g"))].length;

/** Whether more elements with this name open in the code than close. */
const isOpen = (code: string, name: string) => {
	const tag = escapeRegex(name);

	if (name === "") return countOf(code, "<\\s*>") > countOf(code, "</\\s*>");

	const opened = countOf(code, `<\\s*${tag}(?=[\\s/><])`);
	const selfClosed = countOf(code, `<\\s*${tag}(?=[\\s/])(?:=>|"[^"]*"|'[^']*'|[^<>"'])*/>`);

	return opened - selfClosed > countOf(code, `</\\s*${tag}\\s*>`);
};

/**
 * Whether a JSX element with the same name could open before the range and close after it. A
 * type argument can look like an open element, which only leaves more tags unchanged.
 */
const mayBeJsxText = (text: string, { start, end }: Range): boolean => {
	const before = text.slice(0, start);
	const names = new Set(
		[...text.slice(end).matchAll(/<\/\s*([^\s<>/{}]*)\s*>/g)].map(([, name = ""]) => name),
	);
	// A tag in an attribute's string does not open or close anything.
	const unquoted = before.replace(/"[^"\n]*"|'[^'\n]*'/g, "");

	return [...names].some((name) => isOpen(before, name) || isOpen(unquoted, name));
};

/**
 * Finds the doc comments that are certainly in code, not in a string, a regular expression, or
 * the text of a JSX element. It follows only what can contain the text of a comment, and stops
 * at the first character that it could read in two ways with different results. Comments after
 * that point are not returned.
 */
const docComments = (text: string, jsx: boolean): ReadonlyArray<Range> => {
	const found: Array<Range> = [];
	// The brace depth inside each open `${`, innermost last.
	const substitutions: Array<number> = [];
	let inTemplate = false;
	/**
	 * Whether the character may be JSX text, where it would not start what follows it. JSX text
	 * cannot contain `{`, so what comes right after one is code.
	 */
	const isUnsure = (index: number, span: string) =>
		jsx &&
		/`|\/\*/.test(span.slice(1)) &&
		!/\{\s*$/.test(text.slice(0, index)) &&
		mayBeJsxText(text, { start: index, end: index });

	for (let index = 0; index < text.length; index++) {
		const char = text[index];
		const next = text[index + 1];

		if (inTemplate) {
			if (char === "\\") index++;
			else if (char === "`") inTemplate = false;
			else if (char === "$" && next === "{") {
				substitutions.push(0);
				inTemplate = false;
				index++;
			}

			continue;
		}

		if (char === "`") {
			if (isUnsure(index, "``")) return found;

			// A template inside `${` returns to it when its own backtick closes.
			inTemplate = true;
		} else if (char === "{" && substitutions.length > 0) {
			substitutions.push((substitutions.pop() ?? 0) + 1);
		} else if (char === "}" && substitutions.length > 0) {
			const depth = substitutions.pop() ?? 0;

			if (depth === 0) inTemplate = true;
			else substitutions.push(depth - 1);
		} else if (char === '"' || char === "'") {
			const close = closeOnLine(text, index, char);

			if (close === undefined) {
				// Only JSX text can hold a quote that never closes.
				if (!jsx) return found;

				continue;
			}

			const lineEnd = text.indexOf("\n", close);

			if (isUnsure(index, text.slice(index, lineEnd === -1 ? undefined : lineEnd)))
				return found;

			index = close;
		} else if (char === "/" && next === "/") {
			const lineEnd = text.indexOf("\n", index);

			if (lineEnd === -1 || isUnsure(index, text.slice(index, lineEnd))) return found;

			index = lineEnd;
		} else if (char === "/" && next === "*") {
			const close = text.indexOf("*/", index + 2);

			if (close === -1 || isUnsure(index, text.slice(index + 1, close))) return found;

			if (text[index + 2] === "*" && close > index + 2)
				found.push({ start: index, end: close + 2 });

			index = close + 1;
		} else if (char === "/") {
			const before = text.slice(0, index);
			const meaning = slashMeaning(before);

			if (jsx && next === ">" && meaning !== "regex") continue;

			if (before.endsWith("<") && jsx) {
				if (!/^\/\s*[^\s<>/{}]*\s*>/.test(text.slice(index, index + 200))) return found;

				continue;
			}

			if (meaning === "division") continue;

			const close = closeOnLine(text, index, "/");

			if (close === undefined) continue;

			if (meaning === "regex" && !jsx) {
				index = close;
				continue;
			}

			if (!hazard.test(text.slice(index + 1, close + 2))) continue;

			if (meaning !== "regex" || isUnsure(index, "``")) return found;

			index = close;
		}
	}

	return found;
};

const commentLine = /^(\s*(?:\/\*\*)?[\s*]*)([\s\S]*)$/;
const sinceNext = /^((?:@\w+[ \t]+)*?@since[ \t]+)@next(?=\s|\*\/|$)/;
/** Opens or closes a code block, also inside a list or quote. */
const fenceLine = /^(?:(?:[->+]|\d+[.)])[ \t]*)*(`{3,}|~{3,})(.*)$/;

const stampComment = (comment: string, version: string) => {
	/** The marker that opened the current code block. Only a marker as long closes it. */
	let open: string | undefined;
	let count = 0;
	const text = comment
		.split("\n")
		.map((line) => {
			const [, lead = "", rest = ""] = commentLine.exec(line) ?? [];
			const [, marker, info = ""] = fenceLine.exec(rest.replace(/\s*(?:\*\/)?$/, "")) ?? [];

			if (open === undefined) {
				if (marker !== undefined && !(marker.startsWith("`") && info.includes("`")))
					open = marker;
			} else if (marker?.startsWith(open) && info.trim() === "") {
				open = undefined;

				return line;
			}

			if (open !== undefined) return line;

			return `${lead}${rest.replace(sinceNext, (_, tag: string) => {
				count++;
				return `${tag}${version}`;
			})}`;
		})
		.join("\n");

	return { text, count };
};

export const isSupportedSource = (path: string) => /\.(?:[cm]?ts|tsx)$/.test(path);

/** `skipped` holds the line of each mention that stayed, starting at 1. */
export const stampSince = (
	path: string,
	text: string,
	version: string,
): { readonly text: string; readonly count: number; readonly skipped: ReadonlyArray<number> } => {
	let result = "";
	let count = 0;
	let end = 0;
	const jsx = path.endsWith(".tsx");

	for (const range of docComments(text, jsx)) {
		const stamped = stampComment(text.slice(range.start, range.end), version);

		if (stamped.count === 0 || (jsx && mayBeJsxText(text, range))) continue;

		result += text.slice(end, range.start) + stamped.text;
		count += stamped.count;
		end = range.end;
	}

	result += text.slice(end);

	return {
		text: result,
		count,
		skipped: [...result.matchAll(/@since[ \t]+@next(?![\w-])/g)].map(
			({ index }) => result.slice(0, index).split("\n").length,
		),
	};
};
