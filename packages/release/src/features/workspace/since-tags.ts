import type { Budget } from "./doc-comments.ts";
import { docComments, stepCost } from "./doc-comments.ts";

/** Far more than ordinary source needs. It bounds the time and memory that any input takes. */
const workLimit = 8_000_000;

const mention = /@since[ \t]+@next(?![\w-])/g;
/** The start of the comment or the line's `*`, then the text. */
const commentLine = /^([ \t]*\/\*\*|[ \t]*\*(?!\/)|)([^]*)$/;
const sinceNext = /^([ \t]*)((?:@\w+[ \t]+)*?@since[ \t]+)@next(?=\s|\*\/|$)/;
/** A code block's marker, alone or right after `@example`, then the block's language. */
const fenceLine = /^([ \t]*)(@example[ \t]+)?(`{3,}|~{3,}(?!~))([^`]*)$/;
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

/** The start of any HTML. The groups match only a tag without attributes. */
const htmlStart = /<(?=[a-z/!?])(?:(\/?)([a-z][a-z\d-]*)[ \t]*\/?>)?/gi;
/** Elements that need no end tag. */
const endless = /^(?:br|hr|li|p)$/i;

/** Whether some of the lines start with `*` and others do not. */
const mixesStars = (lines: ReadonlyArray<string>) => {
	const starred = lines
		.filter((line) => /\S/.test(line) && !/^\s*\**\/$/.test(line.trimEnd()))
		.map((line) => /^[ \t]*\*(?!\/)/.test(line));

	return starred.includes(true) && starred.includes(false);
};

const isBlank = (line: string) => /^\*?$/.test(line.trim());

/**
 * Whether the lines after a marker close its block for certain. A blank line can end a caption
 * instead, and with more markers the next one could open a block of its own.
 */
const closeOneBlock = (lines: ReadonlyArray<string>) => {
	const markers = lines.flatMap((line, index) => (/`{3}|~{3}/.test(line) ? [index] : []));

	return markers.length === 1 && !lines.slice(0, markers[0]).some(isBlank);
};

/**
 * Stamps the tags that start a line and are not part of an example in Markdown. After text that
 * readers could end in different places, later tags stay. Only two kinds of example have a clear
 * end: a block that is not in a list or quote and whose markers are the same, and an HTML element
 * without attributes, blank lines, or other HTML inside. Returns `undefined` when the budget runs out.
 */
const stampComment = (comment: string, version: string, budget: Budget) => {
	const lines = comment.split(/(?<=\n|\r(?!\n))/);
	const shared = sharedIndent(lines.slice(1));
	/** The marker of the block that is open. */
	let block: string | undefined;
	let isUnclear = mixesStars(lines.slice(1));
	let hasList = false;
	let hasHtml = false;
	/** The name of the HTML element that is open. */
	let element: string | undefined;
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
			// A code span can take this much longer to find on a line with backticks.
			budget.left -= stepCost + rest.length * (1 + countOf(rest, /`/g));

			if (isUnclear || budget.left < 0) return line;

			if (/`{3}|~{3}/.test(rest)) {
				const [, indent = "", example, marker, info = ""] =
					fenceLine.exec(rest.replace(/\*\/$/, "").trimEnd()) ?? [];
				const isPlain =
					marker !== undefined &&
					shallow.test(indent) &&
					!(hasList && indent.length > (star === "" ? 0 : 1));
				const isEnd = marker === block && example === undefined && info.trim() === "";
				// Text that starts on the line of `/**` or `@example` can be a caption.
				const isStart =
					block === undefined &&
					!mayOpenSpan &&
					!hasHtml &&
					((example === undefined && index > 0) ||
						(/^\s*\S*$/.test(info) && closeOneBlock(lines.slice(index + 1))));
				isUnclear = !isPlain || !(isEnd || isStart);
				block = block === undefined ? marker : undefined;

				return line;
			}

			if (block?.startsWith("`")) return line;

			// The pairs on a line are unclear after an escape, or when a span can end on the line.
			const prose = mayOpenSpan || rest.includes("\\`") ? rest : rest.replace(codeSpan, "");

			if (block !== undefined) {
				// Readers that do not know `~~~` can start a code span in such a block.
				isUnclear = prose.includes("`");

				return line;
			}

			const [, indent = "", tag] = sinceNext.exec(rest) ?? [];
			const isTag =
				tag !== undefined &&
				shallow.test(indent) &&
				element === undefined &&
				!(mayOpenSpan && closesSpan(index));
			hasList ||= /^[ \t>]*(?:[-*+]|\d+[.)])(?:\s|$)/.test(rest);
			mayOpenSpan = /\S/.test(rest) && (mayOpenSpan || prose.includes("`"));
			// After a blank line, an end tag can be part of an indented code block.
			isUnclear = element !== undefined && !/\S/.test(rest);

			for (const [, slash, name] of prose.matchAll(htmlStart)) {
				const isEnd = slash === "/" && name?.toLowerCase() === element;
				const isStart = slash === "" && element === undefined;
				hasHtml = true;
				isUnclear ||= mayOpenSpan;

				if (element === undefined && endless.test(name ?? "")) continue;

				isUnclear ||= !(isEnd || isStart);
				element = isStart ? name?.toLowerCase() : undefined;
			}

			// Backticks can be plain text after HTML, and then the HTML between them counts.
			isUnclear ||= hasHtml && countOf(rest, htmlStart) !== countOf(prose, htmlStart);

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
