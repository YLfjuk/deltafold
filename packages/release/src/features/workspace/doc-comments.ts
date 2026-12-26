export type Range = { readonly start: number; readonly end: number };

/** The work that is left for one file, in characters. Below zero, the file is skipped. */
export type Budget = { left: number };

/**
 * What a reading is inside of. Equal nesting is the same object, so readings that meet again
 * continue as one.
 */
type Frame = {
	/** `types` holds the type arguments of a tag, and `text` the children of an element. */
	readonly kind: "code" | "braces" | "template" | "tag" | "types" | "text";
	/** The name of the element, for `tag` and `text`. */
	readonly name: string;
	readonly parent: Frame | undefined;
	readonly children: Map<string, Frame>;
};

type Step = Range & { readonly from: Frame; readonly to: Frame; readonly isComment: boolean };

/** What one step, or one line of a comment, takes besides reading its text. */
export const stepCost = 32;

/** Characters that mean nothing on their own, for each kind of frame. */
const plain = {
	code: /[^"'`{}/<]+/y,
	braces: /[^"'`{}/<]+/y,
	template: /[^`\\$]+/y,
	tag: /[\s\p{ID_Continue}$\p{Join_Control}.:=\\-]+/uy,
	types: /[^"'`{}/<>=]+/y,
	text: /[^{}<>]+/y,
} as const;
const space = /\s+/y;
const namePart = /[\p{ID_Continue}$\p{Join_Control}\\-]+/uy;

/**
 * Reads the string or regular expression that starts at `start`. `end` is where reading stopped,
 * also when nothing closed it.
 */
const readLiteral = (text: string, start: number) => {
	const close = text[start];
	let inClass = false;

	for (let index = start + 1; index < text.length; index++) {
		const char = text[index];

		if (char === "\n") return { end: index, isClosed: false };

		if (char === "\\") {
			const isLineEnd = /^\r?\n/.test(text.slice(index + 1, index + 3));

			// A backslash continues a string on the next line, but not a regular expression.
			if (isLineEnd && close === "/") return { end: index, isClosed: false };

			index += text.startsWith("\r\n", index + 1) ? 2 : 1;
		} else if (close === "/" && char === "[") inClass = true;
		else if (close === "/" && char === "]") inClass = false;
		else if (char === close && !inClass) return { end: index + 1, isClosed: true };
	}

	return { end: text.length, isClosed: false };
};

const push = (parent: Frame, kind: Frame["kind"], name = ""): Frame => {
	const key = `${kind} ${name}`;
	const existing = parent.children.get(key);

	if (existing !== undefined) return existing;

	const frame = { kind, name, parent, children: new Map<string, Frame>() };
	parent.children.set(key, frame);

	return frame;
};

const addFrame = (frames: Map<number, Set<Frame>>, position: number, frame: Frame) => {
	const existing = frames.get(position);

	if (existing === undefined) frames.set(position, new Set([frame]));
	else existing.add(frame);
};

/** The doc comments that every step from `root` to the end of the text agrees on. */
const agreedComments = (
	text: string,
	steps: ReadonlyArray<Step>,
	root: Frame,
): ReadonlyArray<Range> => {
	const reachesEnd = new Map([[text.length, new Set([root])]]);
	const used: Array<Step> = [];

	for (let index = steps.length - 1; index >= 0; index--) {
		const step = steps[index];

		if (step === undefined || !reachesEnd.get(step.end)?.has(step.to)) continue;

		addFrame(reachesEnd, step.start, step.from);
		used.push(step);
	}

	const spans: Array<{ readonly start: number; end: number; isComment: boolean }> = [];

	for (let index = used.length - 1; index >= 0; index--) {
		const step = used[index];
		const last = spans[spans.length - 1];

		if (step === undefined) continue;

		if (last === undefined || step.start >= last.end) {
			spans.push({ start: step.start, end: step.end, isComment: step.isComment });
			continue;
		}

		last.isComment &&= step.isComment && step.start === last.start && step.end === last.end;
		last.end = Math.max(last.end, step.end);
	}

	return spans.filter(
		({ start, end, isComment }) =>
			isComment && text.startsWith("/**", start) && end - start > "/**/".length,
	);
};

/**
 * Finds the doc comments in source that has no syntax errors. A slash can divide or start a
 * regular expression, and `<` can compare or open a JSX element. This follows both readings of
 * each, and drops a reading that meets something it cannot contain or that ends with something
 * open. It returns the comments that all other readings agree on, and none when no reading is
 * left or the budget runs out.
 */
export const docComments = (source: string, jsx: boolean, budget: Budget): ReadonlyArray<Range> => {
	// These end a line in code but not in a string.
	if (/[\u2028\u2029]/.test(source)) return [];

	// A carriage return can end a line alone. Positions stay the same.
	const text = source.replace(/\r(?!\n)/g, "\n");
	const root: Frame = { kind: "code", name: "", parent: undefined, children: new Map() };
	const pending = new Map<number, Set<Frame>>();
	const steps: Array<Step> = [];
	/** An escape can spell the same name in another way, so those names cannot be compared. */
	let hasEscapedName = false;

	const spend = (from: number, end: number) => {
		budget.left -= end - from;

		return end;
	};
	const runEnd = (pattern: RegExp, at: number) => {
		pattern.lastIndex = at;

		return spend(at, pattern.test(text) ? pattern.lastIndex : at);
	};
	/** The position after the next `close`, or `undefined`. */
	const after = (close: string, at: number) => {
		const index = text.indexOf(close, at);
		spend(at, index === -1 ? text.length : index);

		return index === -1 ? undefined : index + close.length;
	};
	const lineEnd = (at: number) => {
		const index = text.indexOf("\n", at);

		return spend(at, index === -1 ? text.length : index);
	};
	const closeAt = (at: number) => {
		const { end, isClosed } = readLiteral(text, at);
		spend(at, end);

		return isClosed ? end : undefined;
	};
	/** The end of the comment at `at`, or `undefined` when there is none or it stays open. */
	const commentEnd = (at: number) => {
		if (text.startsWith("//", at)) return lineEnd(at);

		return text.startsWith("/*", at) ? after("*/", at + 2) : undefined;
	};
	/** The end of the space and comments, which can stand between any two parts of a tag. */
	const triviaEnd = (at: number) => {
		let end = runEnd(space, at);

		for (let next = commentEnd(end); next !== undefined; next = commentEnd(end))
			end = runEnd(space, next);

		return end;
	};
	/** The name of a tag, such as `UI.Code`, without the space and comments in it. */
	const nameAt = (at: number) => {
		let name = "";
		let start = triviaEnd(at);

		for (;;) {
			const end = runEnd(namePart, start);
			const separator = triviaEnd(end);
			const part = text.slice(start, end);
			name += part;
			hasEscapedName ||= part.includes("\\u");

			if (end === start || !/[.:]/.test(text.charAt(separator))) return { name, end };

			name += text.charAt(separator);
			start = triviaEnd(separator + 1);
		}
	};

	const closed = new Set<string>();

	for (
		let at = jsx ? text.indexOf("</") : -1;
		at !== -1 && budget.left >= 0;
		at = text.indexOf("</", at + 2)
	)
		closed.add(nameAt(at + 2).name);

	const visit = (at: number, from: Frame) => {
		const { kind, parent } = from;
		const char = text.charAt(at);
		const next = text.charAt(at + 1);
		const move = (end: number | undefined, to: Frame | undefined, isComment = false) => {
			if (end === undefined || to === undefined) return;

			budget.left -= stepCost;
			steps.push({ start: at, end, from, to, isComment });
			addFrame(pending, end, to);
		};
		const openElement = () => {
			const { name, end } = nameAt(at + 1);

			if (name !== "" || text[triviaEnd(end)] === ">") move(end, push(from, "tag", name));
		};
		const end = runEnd(plain[kind], at);

		if (end > at) {
			move(end, from);

			return;
		}

		if (kind === "template") {
			if (char === "`") move(at + 1, parent);
			else if (char === "\\") move(at + 2, from);
			else if (next === "{") move(at + 2, push(from, "braces"));
			else move(at + 1, from);

			return;
		}

		if (kind === "text") {
			if (char === "{") move(at + 1, push(from, "braces"));
			else if (char === "<" && next === "/") {
				const close = nameAt(at + 2);
				const tagEnd = triviaEnd(close.end);

				if (close.name === from.name && text[tagEnd] === ">") move(tagEnd + 1, parent);
			} else if (char === "<") openElement();

			return;
		}

		if (char === "/" && (next === "/" || next === "*")) move(commentEnd(at), from, true);
		else if (char === "{") move(at + 1, push(from, "braces"));
		else if (kind === "tag") {
			if (char === '"' || char === "'") move(after(char, at + 1), from);
			else if (char === "/") {
				const close = triviaEnd(at + 1);

				if (text[close] === ">") move(close + 1, parent);
			} else if (char === ">" && parent !== undefined && closed.has(from.name))
				move(at + 1, push(parent, "text", from.name));
			else if (char === "<") {
				move(at + 1, push(from, "types"));
				openElement();
			}
		} else if (char === '"' || char === "'") move(closeAt(at), from);
		else if (char === "`") move(at + 1, push(from, "template"));
		else if (kind === "types") {
			if (char === "=") move(at + (next === ">" ? 2 : 1), from);
			else if (char === ">") move(at + 1, parent);
			else if (char === "<") move(at + 1, push(from, "types"));
		} else if (char === "}") {
			if (kind === "braces") move(at + 1, parent);
		} else if (char === "/") {
			move(at + 1, from);
			move(closeAt(at), from);
		} else if (!jsx) move(at + 1, from);
		// In a `.tsx` file, `</` always starts a closing tag, unless a comment follows the `<`.
		else if (next !== "/" || text[at + 2] === "*") {
			move(at + 1, from);
			openElement();
		}
	};

	addFrame(pending, text.startsWith("#!") ? lineEnd(0) : 0, root);

	for (let at = 0; at < text.length; at++) {
		for (const frame of pending.get(at) ?? []) {
			visit(at, frame);

			if (budget.left < 0) return [];
		}

		pending.delete(at);
	}

	return hasEscapedName ? [] : agreedComments(text, steps, root);
};
