type Range = { readonly start: number; readonly end: number };

/** After one of these, a slash starts a regular expression and cannot divide. */
const beforeRegex =
	/(?:[(,=:[&|?;{+*%^~]|=>|\b(?:return|typeof|case|in|of|do|else|void|delete|throw|await|yield))$/;
/** Text between two slashes that means something else when the slashes divide. */
const hazard = /["'`{}]|\/[*/]/;

/** The end of a string or regular expression that starts at `start`, or `undefined`. */
const closeOnLine = (text: string, start: number, close: string): number | undefined => {
	let inClass = false;

	for (let index = start + 1; index < text.length; index++) {
		const char = text[index];

		if (char === "\\") index++;
		else if (char === "\n") return undefined;
		else if (close === "/" && char === "[") inClass = true;
		else if (close === "/" && char === "]") inClass = false;
		else if (char === close && !inClass) return index;
	}

	return undefined;
};

/**
 * Finds the doc comments that are certainly in code, not in a string or template. It follows
 * only what can contain the text of a comment, and stops at the first character that it could
 * read in two ways with different results. Comments after that point are not returned.
 */
const docComments = (text: string): ReadonlyArray<Range> => {
	const found: Array<Range> = [];
	// The brace depth inside each open `${`, innermost last.
	const substitutions: Array<number> = [];
	let inTemplate = false;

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
			// A template inside `${` returns to it when its own backtick closes.
			inTemplate = true;
		} else if (char === "{" && substitutions.length > 0) {
			substitutions.push((substitutions.pop() ?? 0) + 1);
		} else if (char === "}" && substitutions.length > 0) {
			const depth = substitutions.pop() ?? 0;

			if (depth === 0) inTemplate = true;
			else substitutions.push(depth - 1);
		} else if (char === '"' || char === "'") {
			// A quote that never closes is an apostrophe in JSX text.
			index = closeOnLine(text, index, char) ?? index;
		} else if (char === "/" && next === "/") {
			const lineEnd = text.indexOf("\n", index);

			if (lineEnd === -1) return found;

			index = lineEnd;
		} else if (char === "/" && next === "*") {
			const close = text.indexOf("*/", index + 2);

			if (close === -1) return found;

			if (text[index + 2] === "*" && close > index + 2)
				found.push({ start: index, end: close + 2 });

			index = close + 1;
		} else if (char === "/" && next !== ">" && text[index - 1] !== "<") {
			const close = closeOnLine(text, index, "/");

			if (close === undefined || !hazard.test(text.slice(index + 1, close + 1))) continue;

			if (!beforeRegex.test(text.slice(0, index).trimEnd().slice(-12))) return found;

			index = close;
		}
	}

	return found;
};

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const countOf = (text: string, pattern: string) =>
	[...text.matchAll(new RegExp(pattern, "g"))].length;

/** Whether a JSX element with the same name could open before the range and close after it. */
const mayBeJsxText = (text: string, { start, end }: Range): boolean => {
	const before = text.slice(0, start);
	const names = new Set(
		[...text.slice(end).matchAll(/<\/([\w$.:-]*)\s*>/g)].map(([, name = ""]) => name),
	);

	return [...names].some((name) => {
		const tag = escapeRegex(name);
		const opened = countOf(before, name === "" ? "<>" : `<${tag}(?=[\\s/>])`);
		const selfClosed = name === "" ? 0 : countOf(before, `<${tag}(?=[\\s/])(?:=>|[^<>])*/>`);

		return opened - selfClosed > countOf(before, `</${tag}\\s*>`);
	});
};

const commentLine = /^(\s*(?:\/\*\*)?[\s*]*)([\s\S]*)$/;
const sinceNext = /^((?:@\w+[ \t]+)*?@since[ \t]+)@next(?=\s|\*\/|$)/;
const fence = /^(```|~~~)(?!.*\1)/;

const stampComment = (comment: string, version: string) => {
	let fenced = false;
	let count = 0;
	const text = comment
		.split("\n")
		.map((line) => {
			const [, lead = "", rest = ""] = commentLine.exec(line) ?? [];

			if (fence.test(rest)) fenced = !fenced;

			if (fenced) return line;

			return `${lead}${rest.replace(sinceNext, (_, tag: string) => {
				count++;
				return `${tag}${version}`;
			})}`;
		})
		.join("\n");

	return { text, count };
};

export const isSupportedSource = (path: string) => /\.[cm]?tsx?$/.test(path);

/** `skipped` holds the line of each mention that stayed, starting at 1. */
export const stampSince = (
	path: string,
	text: string,
	version: string,
): { readonly text: string; readonly count: number; readonly skipped: ReadonlyArray<number> } => {
	let result = "";
	let count = 0;
	let end = 0;

	for (const range of docComments(text)) {
		const stamped = stampComment(text.slice(range.start, range.end), version);

		if (stamped.count === 0 || (path.endsWith(".tsx") && mayBeJsxText(text, range))) continue;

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
