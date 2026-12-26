import type { Budget } from "./doc-comments.ts";
import { docComments, stepCost } from "./doc-comments.ts";

/** Far more than ordinary source needs. It bounds the time and memory that any input takes. */
const workLimit = 8_000_000;

const mention = /@since[ \t]+@next(?![\w-])/g;
/** The start of the comment or the line's `*`, then the text. */
const commentLine = /^([ \t]*\/\*\*|[ \t]*\*(?!\/)|)([^]*)$/;
const sinceNext = /^([ \t]*)((?:@\w+[ \t]+)*?@since[ \t]+)@next(?=\s|\*\/|$)/;
/** A code block's marker, after a list or quote prefix. A block can also open after a tag. */
const fenceLine =
	/^([ \t]*(?:@\w+[^`~]*?)?(?:(?:[-*+]|\d+[.)])[ \t]{1,4}|>[ \t]{0,4})*)(`{3,}|~{3,})(.*)$/;
const codeSpan = /(`+)(?!`)[^]*?[^`]\1(?!`)/g;

/** The indentation that every line without a `*` shares. */
const sharedIndent = (lines: ReadonlyArray<string>) => {
	const indents = lines
		.filter((line) => /\S/.test(line) && !/^\s*\*/.test(line))
		.map((line) => /^[ \t]*/.exec(line)?.[0] ?? "");
	const shared = indents.reduce(
		(shortest, indent) => (indent.length < shortest.length ? indent : shortest),
		indents[0] ?? "",
	);

	return indents.every((indent) => indent.startsWith(shared)) ? shared : "";
};

const countOf = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].length;

/** How many `<pre>`, `<code>`, and HTML comments open in the text, less those that close. */
const openedIn = (text: string) => ({
	tags: countOf(text, /<(?:pre|code)\b/gi) - countOf(text, /<\/(?:pre|code)\b/gi),
	comments: countOf(text, /<!--/g) - countOf(text, /-->/g),
});

const isBlank = (line: string) => /^\*?$/.test(line.trim());

/** The start of `@example ```ts`, where the block can be the example. */
const exampleTag = /^[ \t]*(?:@\w+[ \t]+)*@example[ \t]*$/;

/**
 * Whether the lines after a marker close its block for certain. A blank line can end a caption
 * instead, and with more markers the next one could open a block of its own.
 */
const closeOneBlock = (lines: ReadonlyArray<string>) => {
	const markers = lines.flatMap((line, index) => (/`{3}|~{3}/.test(line) ? [index] : []));

	return markers.length === 1 && !lines.slice(0, markers[0]).some(isBlank);
};

type Fence = {
	readonly marker: string;
	/** What later lines of the same list item or quote start with. */
	readonly prefix: string;
	/**
	 * `"nested"` blocks open right after a list or quote marker, and `"indented"` ones may belong
	 * to an earlier list item. Nothing certainly closes an `"unclear"` one.
	 */
	readonly kind: "top" | "nested" | "indented" | "unclear";
};

/**
 * Stamps the tags that start a line and are not part of an example in Markdown. Returns
 * `undefined` when the budget runs out.
 */
const stampComment = (comment: string, version: string, budget: Budget) => {
	const lines = comment.split(/(?<=\n|\r(?!\n))/);
	const shared = sharedIndent(lines.slice(1));
	let open: Fence | undefined;
	let hasList = false;
	const html = { tags: 0, comments: 0 };
	let inParagraph = false;
	/** Whether a line since the last blank one has a backtick that no other one there closes. */
	let mayOpenSpan = false;
	let count = 0;
	/** Whether a code span that opened earlier could end on this line or after it. */
	const closesSpan = (index: number) => {
		for (let at = index; at < lines.length; at++) {
			const line = lines[at] ?? "";
			budget.left -= line.length + 1;

			if (isBlank(line)) return false;

			if (line.includes("`")) return true;
		}

		return false;
	};
	const text = lines
		.map((line, index) => {
			const [, star = "", afterStar = ""] = commentLine.exec(line) ?? [];
			const lead = star === "" && line.startsWith(shared) ? shared : star;
			const rest = star === "" ? line.slice(lead.length) : afterStar;
			// More space than this starts an indented code block. One space after `*` is usual.
			const shallow = star === "" ? /^ {0,3}$/ : /^(?: {0,4}|\t)$/;
			const isFence = /`{3}|~{3}/.test(rest);
			const ticks = countOf(rest, /`/g);
			// The patterns below can take this much longer on a line with these characters.
			budget.left -= stepCost + rest.length * (1 + ticks + (isFence ? rest.length : 0));

			if (budget.left < 0) return line;

			const [, prefix = "", marker, info = ""] =
				(isFence ? fenceLine.exec(rest.replace(/\*\/$/, "").trimEnd()) : undefined) ?? [];

			// A list item or quote ends before a line without its prefix, and so does its block.
			// How far a tab reaches depends on the column, so it does not show such an end.
			if (
				open !== undefined &&
				!rest.startsWith(open.prefix) &&
				!/^ *\t/.test(rest) &&
				(/\S/.test(rest) || open.prefix.includes(">"))
			) {
				if (open.kind === "nested") open = undefined;
				else if (open.kind === "indented") open = { ...open, kind: "unclear" };
			}

			if (open !== undefined) {
				if (
					open.kind !== "unclear" &&
					marker?.startsWith(open.marker) &&
					info.trim() === "" &&
					(open.kind === "top" ? shallow.test(prefix) : prefix === open.prefix)
				)
					open = undefined;

				return line;
			}

			if (marker !== undefined && !(marker.startsWith("`") && info.includes("`"))) {
				const container = prefix.replace(/@\w.*/, "");
				const isExample =
					exampleTag.test(prefix) &&
					/^\s*\S*$/.test(info) &&
					closeOneBlock(lines.slice(index + 1));
				const isNested = container.trim() !== "";
				const isIndented = hasList && container.length > (star === "" ? 0 : 1);
				open = {
					marker,
					prefix: container.replace(/[^>\s]/g, " "),
					// After a tag, a marker can be part of the text, as in "Use ~~~ here".
					// Deeper markers can be text in an indented code block, and only a list that
					// starts at 1 can follow a paragraph without a blank line.
					kind:
						(prefix.includes("@") && !isExample) ||
						!shallow.test(/^[ \t]*/.exec(container)?.[0] ?? "") ||
						(inParagraph && /\d/.test(container.replace(/\b1[.)]/g, "")))
							? "unclear"
							: isNested
								? "nested"
								: isIndented
									? "indented"
									: "top",
				};
				hasList ||= isNested;

				return line;
			}

			const [, indent = "", tag] = sinceNext.exec(rest) ?? [];
			const isTag =
				tag !== undefined &&
				shallow.test(indent) &&
				html.tags <= 0 &&
				html.comments <= 0 &&
				!(mayOpenSpan && closesSpan(index));
			const prose = rest.replace(codeSpan, "");
			const opened = openedIn(prose);
			html.tags += opened.tags;
			html.comments += opened.comments;
			hasList ||= /^[ \t>]*(?:[-*+]|\d+[.)])(?:\s|$)/.test(rest);
			inParagraph = /\S/.test(rest);
			mayOpenSpan = inParagraph && (mayOpenSpan || prose.includes("`"));

			if (!isTag) return line;

			count++;

			return `${lead}${rest.replace(sinceNext, () => `${indent}${tag}${version}`)}`;
		})
		.join("");

	return budget.left < 0 ? undefined : { text, count };
};

export const isSupportedSource = (path: string) => /\.(?:[cm]?ts|tsx)$/.test(path);

const linesOf = (text: string) => text.split(/\r\n|[\n\r\u2028\u2029]/).length;

const stampFile = (text: string, version: string, jsx: boolean) => {
	const budget = { left: workLimit };
	let result = "";
	let count = 0;
	let end = 0;

	for (const range of docComments(text, jsx, budget)) {
		const comment = text.slice(range.start, range.end);

		if (comment.search(mention) === -1) continue;

		const stamped = stampComment(comment, version, budget);

		// A file is stamped as a whole or not at all.
		if (stamped === undefined) return { text, count: 0 };

		result += text.slice(end, range.start) + stamped.text;
		count += stamped.count;
		end = range.end;
	}

	return { text: result + text.slice(end), count };
};

/** `skipped` holds the line of each mention that stayed, starting at 1. */
export const stampSince = (
	path: string,
	text: string,
	version: string,
): { readonly text: string; readonly count: number; readonly skipped: ReadonlyArray<number> } => {
	if (text.search(mention) === -1) return { text, count: 0, skipped: [] };

	const stamped = stampFile(text, version, path.endsWith(".tsx"));
	const skipped: Array<number> = [];
	let line = 1;
	let end = 0;

	for (const { index } of stamped.text.matchAll(mention)) {
		line += linesOf(stamped.text.slice(end, index)) - 1;
		skipped.push(line);
		end = index;
	}

	return { ...stamped, skipped };
};
