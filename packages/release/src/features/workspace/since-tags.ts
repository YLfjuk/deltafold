type Range = { readonly start: number; readonly end: number };

/** The start of a keyword, and not of a longer name or a property. */
const keyword = String.raw`(?<![\p{ID_Continue}$#]|(?<!\.)\.\s*)`;
/** After one of these, a slash starts a regular expression. */
const beforeRegex = new RegExp(
	String.raw`(?:[(,=:[&|?;{*%^~]|(?<!\+)\+|=>|${keyword}(?:return|typeof|case|in|do|else|void|delete|throw|default))$`,
	"u",
);
/**
 * A slash after one of these is not surely a division. They are the other reserved words that
 * are not values, and words that can also be names.
 */
const notValue = new RegExp(
	String.raw`${keyword}(?:await|async|break|catch|class|const|continue|debugger|enum|export|extends|finally|for|function|if|import|instanceof|let|new|of|static|switch|try|var|while|with|yield)$`,
	"u",
);
/** After one of these, a slash divides. */
const beforeDivision = /[\]"'`\p{ID_Continue}$]$/u;
/** Text between two slashes that means something else when the slashes divide. */
const hazard = /["'`{}]|\/[*/]/;

/** `before` is the code in front of the slash, without comments and space at its end. */
const slashMeaning = (before: string, startsLine: boolean): "regex" | "division" | "unclear" => {
	const text = before.slice(-40);

	if (beforeRegex.test(text)) return "regex";

	// A statement can end without a semicolon, so a slash on the next line can start another.
	return !startsLine && beforeDivision.test(text) && !notValue.test(text)
		? "division"
		: "unclear";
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

const rangesOf = (text: string, pattern: string): ReadonlyArray<Range> =>
	[...text.matchAll(new RegExp(pattern, "gu"))].map(({ index, 0: { length } }) => ({
		start: index,
		end: index + length,
	}));

/**
 * The parts of each line that can be inside quotes. Quotes in JSX text need no partner, so
 * unless each one belongs to an attribute, any of them can pair with any other.
 */
const quotedParts = (text: string): ReadonlyArray<Range> =>
	[...text.matchAll(/.+/g)].flatMap(({ 0: line, index }) => {
		const attributes = [...line.matchAll(/=\s*(?:"[^"]*"|'[^']*')/g)];

		if (!/["']/.test(line.replace(/=\s*(?:"[^"]*"|'[^']*')/g, "")))
			return attributes.map((match) => ({
				start: index + match.index,
				end: index + match.index + match[0].length,
			}));

		const first = line.search(/["']/);
		const last = Math.max(line.lastIndexOf('"'), line.lastIndexOf("'"));

		// The partner of a single quote can be on another line.
		return [{ start: index + first, end: index + (first === last ? line.length : last + 1) }];
	});

/** Space and comments, which can stand between any two parts of a tag. */
const trivia = String.raw`(?:\s|/\*[^]*?\*/|//.*\n)*`;

type Context = {
	/** Where the innermost open brace is. JSX text has no braces, so its element opens later. */
	readonly from: number;
	/** The strings, templates, regular expressions, and comments so far. */
	readonly opaque: ReadonlyArray<Range>;
	/** The attribute values with line breaks so far. Their quotes are certainly pairs. */
	readonly values: ReadonlyArray<Range>;
};

/**
 * Whether a JSX element could open before the range and close after it. Every tag counts as
 * open, even one in a string. It counts as closed only when the end of the tag that closes it
 * is certainly code. A name such as `UI.Code` counts by its first part, because space and
 * comments can surround the dot.
 */
const mayBeJsxText = (
	text: string,
	{ start, end }: Range,
	{ from, opaque, values }: Context,
): boolean => {
	const before = text.slice(0, start);
	const names = new Set(
		[
			...text
				.slice(end)
				.matchAll(new RegExp(String.raw`</${trivia}([\p{ID_Continue}$-]*)`, "gu")),
		].map(([, name = ""]) => name),
	);

	if (names.size === 0) return false;

	let unpaired = before;

	for (const value of values)
		unpaired =
			unpaired.slice(0, value.start) +
			unpaired.slice(value.start, value.end).replace(/["']/g, " ") +
			unpaired.slice(value.end);

	const uncertain = [...opaque, ...quotedParts(unpaired)];
	const tags = (pattern: string) => rangesOf(before, pattern).filter((tag) => tag.start >= from);
	// Both ends of the tag must be code: `<` or `</`, and `>` or `/>`.
	const certain = (pattern: string) =>
		tags(pattern).filter(
			(tag) =>
				!uncertain.some(
					(range) =>
						(range.start < tag.start + 2 && range.end > tag.start) ||
						(range.start < tag.end && range.end > tag.end - 2),
				),
		).length;

	return [...names].some((name) => {
		if (name === "") return tags(`<${trivia}>`).length > certain(`</${trivia}>`);

		const tag = String.raw`${trivia}${escapeRegex(name)}(?![\p{ID_Continue}$-])`;

		return (
			tags(`<${tag}`).length >
			certain(`</${tag}[^<>]*>`) + certain(`<${tag}(?:=>|"[^"]*"|'[^']*'|[^<>"'])*/>`)
		);
	});
};

/** The end of the name and `=` in front of a value that is certainly a JSX attribute. */
const attribute = /<[^\s<>{}/=;"'`]+\s(?:[^<>{}]*\s)?[^\s<>{}="']+\s*=$/;
/** Text on a line that starts something longer than the line, or that hides a comment. */
const opensMore = /`|\/\*|=\s*(?:"[^"\n]*|'[^'\n]*)$|\\\r?$/;

/**
 * Finds the doc comments that are certainly in code, not in a string, a regular expression, or
 * the text of a JSX element. It follows only what can contain the text of a comment, and stops
 * at the first character that it could read in two ways with different results. Comments after
 * that point are not returned.
 */
const docComments = (source: string, jsx: boolean): ReadonlyArray<Range> => {
	// These end a line in code but not in a string.
	if (/[\u2028\u2029]/.test(source)) return [];

	// A carriage return can end a line alone. Positions stay the same.
	const text = source.replace(/\r(?!\n)/g, "\n");
	const found: Array<Range> = [];
	const comments: Array<Range> = [];
	const opaque: Array<Range> = [];
	const values: Array<Range> = [];
	/** Open braces, innermost last. */
	const braces: Array<{ readonly start: number; readonly inTemplate: boolean }> = [];
	/** Where a brace closes an object or an attribute's value, and not a block. */
	const valueEnds = new Set<number>();
	let inTemplate = false;
	let templateStart = 0;
	/** False after text that may have hidden a brace. */
	let bracesKnown = true;
	const contextAt = (): Context => ({
		from: bracesKnown ? (braces[braces.length - 1]?.start ?? 0) : 0,
		opaque,
		values,
	});
	/** Whether the character may be JSX text, where it would not start what follows it. */
	const mayBeText = (index: number) =>
		jsx && mayBeJsxText(text, { start: index, end: index }, contextAt());
	/** Whether skipping the text up to `end` could hide the start of something longer. */
	const isUnsure = (index: number, end: number) => {
		const span = text.slice(index + 1, end);
		const hidesMore = opensMore.test(span);
		const hidesBrace = /[{}]/.test(span);

		if (!jsx || !(hidesMore || hidesBrace) || !mayBeText(index)) return false;

		if (hidesBrace) bracesKnown = false;

		return hidesMore || braces.some((brace) => brace.inTemplate);
	};
	const lineEndAfter = (index: number) => {
		const end = text.indexOf("\n", index);

		return end === -1 ? text.length : end;
	};
	/** The code before a position, without the comments and space right before it. */
	const codeBefore = (index: number) => {
		let code = text.slice(0, index).trimEnd();

		for (let last = comments.length - 1; last >= 0; last--) {
			const comment = comments[last];

			if (comment?.end !== code.length) break;

			code = code.slice(0, comment.start).trimEnd();
		}

		return code;
	};

	for (let index = 0; index < text.length; index++) {
		const char = text[index];
		const next = text[index + 1];

		if (inTemplate) {
			if (char === "\\") index++;
			else if (char === "`") {
				opaque.push({ start: templateStart, end: index + 1 });
				inTemplate = false;
			} else if (char === "$" && next === "{") {
				opaque.push({ start: templateStart, end: index });
				braces.push({ start: index, inTemplate: true });
				inTemplate = false;
				index++;
			}

			continue;
		}

		if (char === "`") {
			if (mayBeText(index)) return found;

			// A template inside `${` returns to it when its own backtick closes.
			inTemplate = true;
			templateStart = index;
		} else if (char === "{") {
			braces.push({ start: index, inTemplate: false });
		} else if (char === "}") {
			const brace = braces.pop();

			if (brace?.inTemplate) {
				inTemplate = true;
				templateStart = index;
			} else if (
				brace !== undefined &&
				bracesKnown &&
				(codeBefore(brace.start).endsWith("=") || text.startsWith("...", brace.start + 1))
			)
				valueEnds.add(index);
		} else if (char === '"' || char === "'") {
			const close = closeOnLine(text, index, char);
			const code = jsx ? codeBefore(index) : "";

			if (close === undefined) {
				if (!jsx) return found;

				// Only JSX has quotes that stay open at the end of a line. An attribute's value
				// goes on, and a quote in JSX text is only a character.
				if (!code.endsWith("=")) continue;

				const end = text.indexOf(char, index + 1);

				if (end === -1 || (mayBeText(index) && !attribute.test(code))) return found;

				opaque.push({ start: index, end: end + 1 });
				values.push({ start: index, end: end + 1 });
				index = end;
				continue;
			}

			// A backslash does not escape a quote in an attribute, but it does in code.
			if (
				code.endsWith("=") &&
				text.indexOf(char, index + 1) !== close &&
				code.includes("<", contextAt().from)
			)
				return found;

			if (isUnsure(index, lineEndAfter(close))) return found;

			opaque.push({ start: index, end: close + 1 });
			index = close;
		} else if (jsx && char === "/" && text[index - 1] === "<" && next !== "*") {
			// TypeScript always reads `</` as the start of a closing tag here.
			continue;
		} else if (char === "/" && next === "/") {
			const lineEnd = lineEndAfter(index);

			if (isUnsure(index, lineEnd)) return found;

			const comment = {
				start: index,
				end: index + text.slice(index, lineEnd).trimEnd().length,
			};
			comments.push(comment);
			opaque.push(comment);
			index = lineEnd;
		} else if (char === "/" && next === "*") {
			const close = text.indexOf("*/", index + 2);

			if (close === -1 || isUnsure(index + 1, close)) return found;

			const comment = { start: index, end: close + 2 };

			if (
				text[index + 2] === "*" &&
				close > index + 2 &&
				!(
					jsx &&
					/@since/.test(text.slice(index, close)) &&
					mayBeJsxText(text, comment, contextAt())
				)
			)
				found.push(comment);

			comments.push(comment);
			opaque.push(comment);
			index = close + 1;
		} else if (char === "/") {
			const code = codeBefore(index);
			const startsLine = text.slice(code.length, index).includes("\n");
			const meaning =
				!startsLine && valueEnds.has(code.length - 1)
					? "division"
					: slashMeaning(code, startsLine);

			if (meaning === "division") continue;

			const close = closeOnLine(text, index, "/");

			if (close === undefined) continue;

			if (meaning === "regex" && !jsx) {
				opaque.push({ start: index, end: close + 1 });
				index = close;
				continue;
			}

			if (!hazard.test(text.slice(index + 1, close + 2))) continue;

			if (meaning !== "regex" || mayBeText(index)) return found;

			opaque.push({ start: index, end: close + 1 });
			index = close;
		}
	}

	return found;
};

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
	const shortest = Math.min(...indents.map(({ length }) => length));
	const shared = indents.find(({ length }) => length === shortest) ?? "";

	return indents.every((indent) => indent.startsWith(shared)) ? shared : "";
};

/**
 * Whether a code span could start in the lines before and end in the lines after. That takes a
 * line whose own backticks do not all pair up, and no blank line in between.
 */
const mayBeInSpan = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) => {
	for (const line of after) {
		if (/^\s*\*?\s*$/.test(line)) return false;

		if (line.includes("`"))
			return before.some((earlier) => earlier.replace(codeSpan, "").includes("`"));
	}

	return false;
};

/** Whether `<pre>`, `<code>`, or an HTML comment is still open after the text. */
const endsInHtml = (text: string) => {
	const count = (pattern: RegExp) => [...text.matchAll(pattern)].length;

	return (
		count(/<(?:pre|code)\b/gi) > count(/<\/(?:pre|code)\b/gi) || count(/<!--/g) > count(/-->/g)
	);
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

/** Stamps the tags that start a line and are not part of an example in Markdown. */
const stampComment = (comment: string, version: string) => {
	const lines = comment.split(/(?<=\n|\r(?!\n))/);
	const shared = sharedIndent(lines.slice(1));
	let open: Fence | undefined;
	let hasList = false;
	let html = "";
	/** The lines since the last blank one. */
	let paragraph: Array<string> = [];
	let count = 0;
	const text = lines
		.map((line, index) => {
			const [, star = "", afterStar = ""] = commentLine.exec(line) ?? [];
			const lead = star === "" && line.startsWith(shared) ? shared : star;
			const rest = star === "" ? line.slice(lead.length) : afterStar;
			// More space than this starts an indented code block. One space after `*` is usual.
			const shallow = star === "" ? /^ {0,3}$/ : /^(?: {0,4}|\t)$/;
			const [, prefix = "", marker, info = ""] =
				fenceLine.exec(rest.replace(/\s*(?:\*\/)?$/, "")) ?? [];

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
				const isNested = container.trim() !== "";
				const isIndented = hasList && container.length > (star === "" ? 0 : 1);
				open = {
					marker,
					prefix: container.replace(/[^>\s]/g, " "),
					// Deeper markers can be text in an indented code block, and only a list that
					// starts at 1 can follow a paragraph without a blank line.
					kind:
						!shallow.test(/^[ \t]*/.exec(container)?.[0] ?? "") ||
						(paragraph.length > 0 && /\d/.test(container.replace(/\b1[.)]/g, "")))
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
				!endsInHtml(html) &&
				!mayBeInSpan(paragraph, [rest, ...lines.slice(index + 1)]);
			hasList ||= /^[ \t>]*(?:[-*+]|\d+[.)])(?:\s|$)/.test(rest);
			html += rest.replace(codeSpan, "");
			paragraph = /\S/.test(rest) ? [...paragraph, rest] : [];

			if (!isTag) return line;

			count++;

			return `${lead}${rest.replace(sinceNext, () => `${indent}${tag}${version}`)}`;
		})
		.join("");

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

	for (const range of docComments(text, path.endsWith(".tsx"))) {
		const stamped = stampComment(text.slice(range.start, range.end), version);

		if (stamped.count === 0) continue;

		result += text.slice(end, range.start) + stamped.text;
		count += stamped.count;
		end = range.end;
	}

	result += text.slice(end);

	return {
		text: result,
		count,
		skipped: [...result.matchAll(/@since[ \t]+@next(?![\w-])/g)].map(
			({ index }) => result.slice(0, index).split(/\r\n|[\n\r\u2028\u2029]/).length,
		),
	};
};
