import { Predicate } from "effect";

import { ReleaseSource } from "../workspace/index.ts";
import { isAbsolute, isDeclarationFile, isRelative, withoutByteOrderMark } from "./syntax.ts";

/** A string in the text of a module. */
export type Literal = {
	readonly text: string;
	/**
	 * `static` is the specifier of an import or of `require`, which loads relative to the
	 * module. A `call` can pass its first argument to a loader with another base. A `word` is
	 * a path without an extension in a command. Many words look like one, so it counts only
	 * when it ends like a file that a release can remove, or like one in a hidden directory.
	 * A `list` is a path from arguments that are more likely separate paths, so the search for
	 * hidden directories leaves it out.
	 */
	readonly position: "static" | "call" | "word" | "list" | "other";
	/** Whether it is the specifier of an `import type` or an `export type`. */
	readonly isErased: boolean;
	/** Whether the code uses it to build or to test another string, and not as a whole path. */
	readonly isPart: boolean;
};

/** A file as the strings that lead to it can spell it. */
export type Named = {
	readonly path: string;
	readonly extension: string;
	/** Absolute, canonical, and without the extension. An index also has its directory. */
	readonly forms: ReadonlyArray<string>;
};

const extensionPattern = /\.([cm]?[jt]sx?)$/;
/** Space and comments. Without a match, a string counts as more than it may be. */
const gap = String.raw`\s*(?:(?:\/\*(?:(?!\*\/)[\s\S]){0,500}\*\/|\/\/[^\n\r\u2028\u2029]{0,500}[\n\r\u2028\u2029])\s*){0,20}`;
const quote = String.raw`(["'\`])((?:(?!\1)[^\n])+)\1`;
const quotedPattern = new RegExp(`(?=${quote})`, "g");
/** An escape, which can hide a quote or continue a string on a new line. */
const escape = String.raw`\\(?:\r\n|[\s\S])`;
/** A string as code spells it. */
const stringOf = (mark: string) => String.raw`(["'\`])((?:${escape}|(?!${mark})[^\\\n])+)${mark}`;
const stringPattern = new RegExp(stringOf(String.raw`\1`), "y");
const loadPattern = /(?<![.\w$])(?:require(?:\.resolve)?|import|from)(?![\w$])/g;
/** Methods that search a string for their first argument, or put it between others. */
const searchPattern =
	/\.(?:split|join|replace|replaceAll|includes|startsWith|endsWith|indexOf|lastIndexOf)$/;
/** The separator of `node:path` in a sum. */
const separatorPattern = /(?:[\w$]+\.)*sep\b/y;
const identifier = String.raw`[^\s"'\`(){}[\]*,;:=<>/]+`;
/** The whole word `type`. A name such as `type$` only starts with it. */
const typeWord = String.raw`\btype(?![\w$\\]|[^\x00-\x7F])`;
/**
 * A whole type import or re-export up to its specifier. An alias such as `type A = B` can end
 * without a semicolon, and then the next string belongs to other code.
 */
const erasedPattern = new RegExp(
	String.raw`\b(?:import|export)${gap}${typeWord}${gap}(?:(?:\{[^{}"'\`;]{0,5000}\}|\*(?:${gap}as\s${gap}${identifier})?|${identifier})${gap}\bfrom|${identifier}${gap}=${gap}require${gap}\()${gap}${stringOf(String.raw`\1`)}`,
	"g",
);
/**
 * Any use of `require` other than a direct call, which can give the name another meaning.
 * Reading its cache or comparing `require.main` does not. A word after it on the same line is
 * prose in a comment.
 */
const loaderPattern = new RegExp(
	String.raw`createRequire|\.require\b|(?<![!=]==?\s*(?=require\.main\s*[)&|?;]))\brequire\b(?!(?:\.resolve)?${gap}\(${gap}(?:"(?:${escape}|[^"\\\n])*"|'(?:${escape}|[^'\\\n])*'|\`(?:${escape}|[^\`\\\n])*\`)${gap}[,)]|-|\.cache\b|\.main\s*[!=]==?|[ \t]+(?!(?:as|in|instanceof|satisfies)\b)[A-Za-z])`,
);

/**
 * A string and the paths that it can stand for. An import can add a query or a fragment to a
 * file, and a URL can escape characters.
 */
export const spellingsOf = (text: string): ReadonlyArray<string> => {
	const plain = text.replace(/(?!^)[?#].*$/, "");
	let decoded = plain;

	if (plain.includes("%")) {
		try {
			decoded = decodeURIComponent(plain);
		} catch {
			// It is a file name with a percent sign.
		}
	}

	return [...new Set([text, plain, decoded])];
};

const escapePattern =
	/\\(?:u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|([0-3][0-7]{0,2}|[4-7][0-7]?)|(\r\n|[\s\S]))/g;

/** A text with the characters that its escapes stand for, in JavaScript or in JSON. */
export const unescaped = (text: string) =>
	text.replace(
		escapePattern,
		(_, point?: string, unit?: string, byte?: string, octal?: string, character = "") => {
			const code = Number.parseInt(octal ?? point ?? unit ?? byte ?? "", octal ? 8 : 16);

			if (!Number.isNaN(code)) return code > 0x10ffff ? "" : String.fromCodePoint(code);

			// An escaped end of a line is not part of the string.
			if (/[\r\n\u2028\u2029]/.test(character)) return "";

			return /[bfnrtv]/.test(character) ? " " : character;
		},
	);

/** Whether a pattern matches a module, also with the characters that its escapes stand for. */
const matches = (pattern: RegExp, text: string) =>
	pattern.test(text) || (text.includes("\\") && pattern.test(unescaped(text)));

/**
 * Whether a module can use the `createRequire` of Node. The name of the module alone counts,
 * because code can compute the name of a member.
 */
export const namesCreator = (text: string) =>
	matches(/createRequire|(["'`])(?:node:)?module\1|\bmodule\s*\.\s*constructor\b/, text);

const loaderNamesIn = (text: string) => text.match(/createRequire|\brequire\b/g)?.length ?? 0;

/** Whether a module can create a loader, pass one on, or bind the name `require`. */
export const passesLoader = (text: string) =>
	loaderPattern.test(text) ||
	(text.includes("\\") && loaderNamesIn(unescaped(text)) > loaderNamesIn(text));

/** Whether a module gives `import()` anything but one string. */
const computesImport = (text: string) =>
	/\bimport\s*\(\s*(?!\)|["'`][^"'`$]*["'`]\s*[,)])/.test(text);

/** Whether a module can load a path or a name that it holds in a variable. */
export const loadsValues = (text: string) => passesLoader(text) || computesImport(text);

/** Whether a module adds a string to another one. */
export const buildsStrings = (text: string) => /\+|\$\{|\.(?:concat|join|replace)/.test(text);

export const isPackageManifest = (path: string) => /(?:^|\/)package\.json$/i.test(path);

/** Where the literal at the end of a match starts. */
const startOf = (match: RegExpExecArray, literal: string) =>
	match.index + match[0].length - literal.length - 2;

/**
 * The strings with escapes, and the templates with more than one line. It gives the text
 * between any two quotes, also between two strings, because it does not know which one opens.
 */
const longStringsOf = (text: string) =>
	(text.includes("\\") ? ['"', "'", "`"] : ["`"]).flatMap((mark) => {
		const found: Array<{ readonly index: number; readonly text: string }> = [];
		let start: number | undefined;

		for (const { 0: part, index } of text.matchAll(
			new RegExp(String.raw`\\(?:\r\n|[\s\S])|\n|${mark}`, "g"),
		)) {
			if (part === mark) {
				const between = start === undefined ? "" : text.slice(start + 1, index);

				if (start !== undefined && /[\\\n]/.test(between))
					found.push({ index: start, text: between });

				start = index;
			} else if (part === "\n" && mark !== "`") start = undefined;
		}

		return found;
	});

/**
 * A text and the parts of it that a flag or a list can hold. A path can also have an equals
 * sign or a comma, so each one can also be a part of the path.
 */
const partsOf = (text: string) => {
	const values = Array.from(text.matchAll(/=/g), ({ index }) => text.slice(index + 1));

	return [
		text,
		...values,
		...values.flatMap((value) => value.split(",", 1)),
		...text.split(","),
		...text.split(/[=,]/),
	];
};

/**
 * The arguments of a command, without their quotes and escapes. They can have a space, and an
 * argument can be a command itself, as in `sh -c "node 'a b.ts'"`.
 */
const argumentsOf = (command: string): ReadonlySet<string> => {
	const found = new Set<string>();
	const pending = new Set([command.replace(/\\\r?\n/g, "")]);

	for (const text of pending) {
		for (const [word] of text.matchAll(
			/(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^\s"'\\;&|<>()])+/g,
		)) {
			const plain = word.replace(
				/"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|\\([\s\S])/g,
				(_, double?: string, single?: string, escaped = "") =>
					double?.replace(/\\(["\\$`])/g, "$1") ?? single ?? escaped,
			);
			const quoted = Array.from(
				word.matchAll(/"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'/g),
				([, double, single = ""]) => double ?? single,
			);

			for (const part of partsOf(plain)) found.add(part);

			// Only a shorter text that is a command itself has more to read.
			for (const part of [plain, ...quoted]) {
				found.add(part);

				if (part.length < text.length && /[\s"'\\;&|<>()]/.test(part)) pending.add(part);
			}
		}
	}

	return found;
};

/**
 * The words of a command, and its arguments without their quotes. A file name can have any of
 * the characters between words, so a word also counts with them. A text that starts with a
 * name and a value can be one argument for a program without a shell, as in `--import=a b.ts`.
 */
const wordsOf = (command: string) => [
	...command.split(/[\s"'`,;=&|()<>]+/),
	...command.split(/\s+/),
	...argumentsOf(command),
	...(/^[^\s=]+=/.test(command) ? partsOf(command) : []),
];

/** A value in a template. It can have a quote, a space, or an object. */
const valuePattern = /\$\{(?:[^{}]|\{[^{}]*\})*\}/g;
const runnerPattern = /\b(?:node(?:js)?|bun|deno|tsx|ts-node|jiti|execPath|argv)\b\S*\s/;

/** Whether a command, or code that runs one, has a flag that loads a package before a file. */
export const preloads = (command: string) =>
	/(?:^|[\s"'`=([,])(?:-r|--(?:require|import|loader|experimental-loader))(?=[\s"'`=])/.test(
		command,
	);

/**
 * The words of a command or a flag that can be files. A name without a slash is one only
 * beside a program that runs code, such as `run` in `node run`, or in a flag that loads it.
 */
const filesInCommand = (source: string) => {
	// A string can continue on the next line.
	const command = source.replace(/\\\r?\n/g, "");

	if (!/[\s=,;&|<>(]/.test(command)) return [];

	const isRunner = runnerPattern.test(command) || preloads(command);

	return wordsOf(command.replace(valuePattern, "${}")).filter(
		(word) => isRunner || /[\\/]|^#./.test(word),
	);
};

/**
 * The strings of a module that can name a file, also inside a command. An import gives one
 * file, unless the module computes a part of the path.
 */
export const fileNamesIn = (text: string, literals: ReadonlyArray<Literal>) => [
	...literals.flatMap(({ position, text: string }) =>
		position === "static" && !string.includes("${") ? [] : [string, ...filesInCommand(string)],
	),
	...longStringsOf(text).flatMap(({ text: written }) =>
		[written, unescaped(written)].flatMap(filesInCommand),
	),
];

const isCodePath = (word: string) => /[\\/].*\.[cm]?[jt]sx?$/i.test(word);

/**
 * The paths in a command: a word with a separator, and with an extension or a directory. A
 * name with a dot in front can be a hidden directory, also alone. A manifest can lead a name
 * with `#` to a file.
 */
const pathsInCommand = (command: string) =>
	wordsOf(command).filter(
		(word) =>
			/^#./.test(word) ||
			(/[\\/]|^\.[^.]/.test(word) &&
				!isExternal(word) &&
				(isCodePath(word) || /\/|^\./.test(tailOf(word)))),
	);

/** Whether a string can hold a path beside other words. */
const isCommand = (text: string) => /[\s=,;&|<>]/.test(text);

const pathsInCommands = (commands: ReadonlyArray<string>) =>
	Array.from(new Set(commands.flatMap(pathsInCommand)), (path): Literal => ({
		text: path,
		position: isCodePath(path) && !path.startsWith("#") ? "other" : "word",
		isErased: false,
		isPart: true,
	}));

/**
 * Gives a function that finds the end of the space and the comments at a position. It reads
 * each comment once, because many words in a long comment can look like an import.
 */
const makeSkip = (text: string) => {
	const ends = new Map<number, number>();
	const space = /\s*/y;

	/** Finds the next end of a comment, or the end of the text. */
	const endOf = (pattern: RegExp) => {
		let from = 0;
		let to = -1;

		return (index: number) => {
			if (index < from || index > to) {
				pattern.lastIndex = index;
				from = index;
				to = pattern.exec(text)?.index ?? text.length;
			}

			return to;
		};
	};
	const lineEnd = endOf(/[\n\r\u2028\u2029]/g);
	const blockEnd = endOf(/\*\//g);
	const afterSpace = (index: number) => {
		// A comment without an end takes the rest of the text.
		space.lastIndex = Math.min(index, text.length);
		space.test(text);

		return space.lastIndex;
	};

	return (index: number) => {
		const passed: Array<number> = [];
		let at = afterSpace(index);

		while (!ends.has(at) && text[at] === "/" && /[/*]/.test(text[at + 1] ?? "")) {
			passed.push(at);
			at = afterSpace(text[at + 1] === "/" ? lineEnd(at) : blockEnd(at + 2) + 2);
		}

		const end = ends.get(at) ?? at;

		for (const start of passed) ends.set(start, end);

		return end;
	};
};

/** What a parenthesis calls, if it is a call. After a comment, it is taken for one. */
const calleeOf = (text: string, parenthesis: number) => {
	let end = parenthesis;

	while (/\s/.test(text[end - 1] ?? "")) end--;

	if (text.slice(end - 2, end) === "*/") return "";

	if (text.slice(end - 2, end) === "?.") end -= 2;

	let start = end;

	while (/[.\w$]/.test(text[start - 1] ?? "")) start--;

	if (start < end) return text.slice(start, end);

	return /[)\]>]/.test(text[end - 1] ?? "") ? "" : undefined;
};

/** Gives a function that finds the last `mark` before a position. Positions must not go back. */
const makeLast = (text: string, mark: string) => {
	let last = -1;
	let next = text.indexOf(mark);

	return (index: number) => {
		while (next !== -1 && next < index) {
			last = next;
			next = text.indexOf(mark, next + 1);
		}

		return last;
	};
};

/**
 * Gives a function that tells whether a word seems to be in a comment that ends before `end`.
 * A string before the word can look like a comment. Positions must not go back.
 */
const makeIsInComment = (text: string) => {
	const line = makeLast(text, "\n");
	const lineComment = makeLast(text, "//");
	const blockStart = makeLast(text, "/*");
	const blockEnd = makeLast(text, "*/");

	return (index: number, end: number) => {
		const between = text.slice(index, end);

		// Code after a comment is on another line or after the end of a block. When only space and
		// comments follow the word, that block has the start of another comment.
		return (
			(/[\n\r\u2028\u2029]/.test(between) && lineComment(index) > line(index)) ||
			// The text `/*/` only starts a comment.
			(/\/[/*]|\*\//.test(between) &&
				blockStart(index) !== -1 &&
				blockEnd(index) <= blockStart(index) + 1)
		);
	};
};

/** A path as a join gives it, without `.` and `name/..`. */
const joinedPath = (path: string) => {
	const segments: Array<string> = [];
	const written = path.split("/");

	for (const [index, segment] of written.entries()) {
		const last = segments.at(-1);

		if (segment === "." || (segment === "" && index > 0 && index < written.length - 1))
			continue;

		if (segment === ".." && last !== undefined && !/^(?:\.\.)?$|[${}]/.test(last))
			segments.pop();
		else segments.push(segment);
	}

	const short = segments.join("/");

	return namesFile(short) ? short : path;
};

/** A method that gives a path for its arguments, unlike `require.resolve`. */
const joinPattern = /(?<!\b(?:require|meta)\.)\b(?:join|normalize|resolve)$/;

const readLiterals = (text: string): ReadonlyArray<Literal> => {
	const positions = new Map<number, Literal["position"]>();
	const erased = new Set<number>();
	const searched = new Set<number>();
	/**
	 * Strings after a comment that only ends like an import. They also count as what they were
	 * before it. More than one comment can lead to a string, and the code comes first.
	 */
	const uncertain = new Map<number, Literal["position"]>();
	const doubt = (start: number) => {
		if (!uncertain.has(start)) uncertain.set(start, positions.get(start) ?? "other");
	};
	const isRequireUnproven = passesLoader(text);

	const skip = makeSkip(text);
	/** The string that starts at a position. */
	const stringAt = (index: number) => {
		stringPattern.lastIndex = index;

		return stringPattern.exec(text)?.[2];
	};

	/** The start of the value at a position, behind the parentheses that only group it. */
	const open = (index: number) => {
		let at = skip(index);

		while (text[at] === "(") at = skip(at + 1);

		return at;
	};

	/** What a sum puts before each string that follows a plus sign. */
	const added = new Map<number, string>();

	for (const { 0: plus, index } of text.matchAll(/\+=?/g))
		added.set(
			open(index + plus.length),
			/\bsep[\s)]*$/.test(text.slice(Math.max(0, index - 40), index)) ? "${}/" : "${}",
		);

	/** How many parentheses that call nothing open directly before a position. */
	const groups = new Map<number, number>();

	for (const { index } of text.matchAll(/\(/g))
		if (calleeOf(text, index) === undefined)
			groups.set(skip(index + 1), (groups.get(index) ?? 0) + 1);

	/** Where the code after a string starts, behind the parentheses that only group it. */
	const close = (index: number, length: number) => {
		let at = skip(index + length + 2);

		for (let count = groups.get(index) ?? 0; count > 0 && text[at] === ")"; count--)
			at = skip(at + 1);

		return at;
	};

	/** Where the last argument of a call can start, and the only argument of a join. */
	const lasts = new Set<number>();

	for (const { 0: mark, index } of text.matchAll(/[(,]/g))
		if (mark === "," || joinPattern.test(calleeOf(text, index) ?? ""))
			lasts.add(open(index + 1));

	/**
	 * The paths that a call or a list joins from its last strings, such as
	 * `join(root, "bin", "run")`, and those that a sum gives.
	 */
	const joined: Array<Pick<Literal, "position" | "text">> = [];
	/** The string at a position, which can be empty. */
	const partAt = (index: number) =>
		/^(?:""|''|``)$/.test(text.slice(index, index + 2)) ? "" : stringAt(index);
	let end = 0;

	for (const { index } of text.matchAll(/["'`]/g)) {
		if (index < end) continue;

		const parts: Array<string> = [];
		let at = index;

		for (let part = partAt(at); part !== undefined; part = partAt(at)) {
			parts.push(unescaped(part));
			const last = at + part.length + 2;
			at = close(at, part.length);

			if (parts.length > 1) end = last;

			if (text[at] !== ",") break;

			at = open(at + 1);
		}

		if (!/^(?:\)|\]\s*\.\s*join\b)/.test(text.slice(at, at + 40))) continue;

		if (parts.length < 2 && !lasts.has(index)) continue;

		const written = parts.filter((part) => part !== "").join("/");

		for (const spelling of new Set([written, written.replaceAll("\\", "/")])) {
			const path = joinedPath(spelling);

			joined.push({
				text: isAbsolute(path) || path.startsWith("${") ? path : `\${}/${path}`,
				position:
					parts.filter((part) => /^\.{1,2}[\\/].*[^./\\]/.test(part)).length > 1
						? "list"
						: "other",
			});
		}
	}

	end = 0;

	for (const { index } of text.matchAll(/["'`]/g)) {
		const first = index < end ? undefined : partAt(index);

		if (first === undefined) continue;

		let sum = `${added.get(index) ?? ""}${unescaped(first)}`;
		let at = close(index, first.length);
		let count = added.has(index) ? 2 : 1;

		while (text[at] === "+" && !/[+=]/.test(text[at + 1] ?? "")) {
			at = open(at + 1);
			count++;
			const part = partAt(at);
			separatorPattern.lastIndex = at;
			const separator = separatorPattern.exec(text)?.[0];

			if (part !== undefined) {
				sum += unescaped(part);
				end = at + part.length + 2;
				at = close(at, part.length);
			} else if (separator !== undefined) {
				sum += "/";
				at = skip(at + separator.length);
			} else {
				// Only the end of a path is certain, and here the module computes it.
				count = 0;
				break;
			}
		}

		if (count > 1) joined.push({ text: sum, position: "other" });
	}

	const isCallInComment = makeIsInComment(text);

	for (const { index } of text.matchAll(/\(/g)) {
		const start = skip(index + 1);

		// A parenthesis in a comment can lead to the argument of the call around it.
		if (positions.has(start)) continue;

		const literal = stringAt(start);
		const callee = literal === undefined ? undefined : calleeOf(text, index);

		if (literal === undefined || callee === undefined) continue;

		// Methods such as `split(".")` take the shortest strings, which are no paths there.
		const isMethod = callee.includes(".") && !/[^./]/.test(literal);
		const isCertain = !isCallInComment(index, start);
		positions.set(start, isMethod && isCertain ? "other" : "call");

		if (isCertain && searchPattern.test(callee)) searched.add(start);
	}

	const isLoadInComment = makeIsInComment(text);

	for (const { 0: name, index } of text.matchAll(loadPattern)) {
		const next = skip(index + name.length);
		const isCall = text[next] === "(";

		// A loader can have the name `from`, and then its string is the argument of a call.
		if (name === "from" ? isCall : name !== "import" && !isCall) continue;

		const start = isCall ? skip(next + 1) : next;
		const literal = stringAt(start);

		if (literal === undefined || (name.startsWith("require") && isRequireUnproven)) continue;

		// The string can be only a part of the argument, such as one side of a comparison.
		if (isCall && !/[,)]/.test(text[skip(start + literal.length + 2)] ?? "")) continue;

		if (isLoadInComment(index, start)) doubt(start);

		positions.set(start, "static");
	}

	const isTypeInComment = makeIsInComment(text);

	for (const match of text.matchAll(erasedPattern)) {
		const start = startOf(match, match[2] ?? "");

		if (isTypeInComment(match.index, start)) doubt(start);

		erased.add(start);
	}

	const found = new Map<string, Literal>();
	const add = (literal: Literal) => found.set(JSON.stringify(literal), literal);

	/** Adds the string that starts at `index`, where the code spells it as `written`. */
	const addAt = (index: number, written: string, literal: string) => {
		const whole: Literal = {
			text: literal,
			position: positions.get(index) ?? "other",
			isErased: erased.has(index),
			isPart:
				literal.includes("${") ||
				searched.has(index) ||
				added.has(index) ||
				text[close(index, written.length)] === "+",
		};
		const position = uncertain.get(index);
		add(whole);

		if (position !== undefined) add({ ...whole, position, isErased: false });
	};

	for (const { 2: literal = "", index } of text.matchAll(quotedPattern))
		// A loader gets the string without its escapes, which the loop below adds.
		if (positions.get(index) !== "static" || !literal.includes("\\"))
			addAt(index, literal, literal);

	// A string can be a command or a flag that holds a path beside other words.
	const commands = Array.from(found.values()).flatMap((literal) =>
		isCommand(literal.text) && !literal.isErased ? literal.text : [],
	);

	for (const { index, text: written } of longStringsOf(text)) {
		const plain = unescaped(written);

		if (!erased.has(index)) commands.push(written, plain);

		if (plain !== written && !plain.includes("\n")) addAt(index, written, plain);
	}

	for (const path of joined) add({ ...path, isErased: false, isPart: true });

	for (const literal of pathsInCommands(commands)) add(literal);

	return [...found.values()];
};

let latest: { readonly text: string; readonly literals: ReadonlyArray<Literal> } | undefined;

/**
 * The strings of a module, and the paths in those that are commands. It does not parse the
 * text, so it also finds strings in comments and the text between two strings. It keeps the
 * last result, because each step of an analysis asks for the same module again.
 */
export const literalsOf = (text: string) => {
	if (latest?.text !== text) latest = { text, literals: readLiterals(text) };

	return latest.literals;
};

export const nameOf = (path: string, absolute: string): Named => {
	const [, extension = ""] = extensionPattern.exec(absolute) ?? [];
	const stem = absolute.replace(extensionPattern, "");

	return {
		path,
		extension,
		forms: stem.endsWith("/index") ? [stem, stem.slice(0, -"/index".length)] : [stem],
	};
};

/** The end of a path that is certain, without the parts that are computed. */
export const tailOf = (text: string) => {
	const fixed = text.includes("${") ? text.slice(text.lastIndexOf("}") + 1) : text;
	const segments: Array<string> = [];

	for (const segment of fixed
		.replace(/^file:/i, "")
		.replace(/\\+/g, "/")
		.split("/")) {
		if (segment === "..") segments.pop();
		else if (segment !== "" && segment !== ".") segments.push(segment);
	}

	return segments.join("/");
};

/** Whether a string is more than dots and slashes, such as `./`, which name a directory. */
export const namesFile = (text: string) => /[^./]/.test(text);

/**
 * Whether a string outside an import could be what a loader gets: a path, a directory such as
 * `.`, or a name that a manifest maps. Only the last two can be in a constant without a slash,
 * and only a name with `#` can then have a space.
 */
export const couldLoad = ({ position, text }: Literal) =>
	position !== "static" &&
	position !== "word" &&
	position !== "list" &&
	(namesFile(text) || isRelative(text)) &&
	(position === "call" || /^#|\//.test(text) || isRelative(text) || !/\s/.test(text));

const isExternal = (text: string) => /^(?!file:)[a-z][a-z\d+.-]+:/i.test(text);

/** Loaders for TypeScript can take the extension of the compiled file. */
const allows = (written: string, { extension }: Named) =>
	written === "" ||
	written === extension ||
	(written.includes("js") &&
		(extension === written.replace("js", "ts") || (written === "js" && extension === "tsx")));

const split = (path: string) => {
	const [, extension = ""] = extensionPattern.exec(path) ?? [];

	return { extension, stem: path.replace(extensionPattern, "") };
};

/** The ways to read a path. A directory can also have a name such as `file.js`. */
const splitsOf = (path: string) => {
	const parts = split(path);

	return parts.extension === "" ? [parts] : [parts, { extension: "", stem: path }];
};

/**
 * Whether a string could be a path to a file from some directory. A single name without
 * `./` counts only with the exact extension, because most such strings are ids.
 */
export const couldName = ({ position, text }: Literal, file: Named) => {
	const tail = tailOf(text);

	if (isExternal(text)) return false;

	// `.` and `..` lead to an index.
	if (tail === "") return isRelative(text) && position !== "other" && file.forms.length > 1;

	return splitsOf(tail).some(
		({ extension, stem }) =>
			stem !== "" &&
			(stem.includes("/") ||
				isRelative(text) ||
				(extension !== "" && extension === file.extension)) &&
			allows(extension, file) &&
			file.forms.some((form) => form === stem || form.endsWith(`/${stem}`)),
	);
};

/** Whether a string ends with the name of a file, below a directory that could be a link. */
export const endsLike = (text: string, file: Named) =>
	!isExternal(text) &&
	(text.includes("/") || isRelative(text)) &&
	namesFile(text) &&
	splitsOf(tailOf(text)).some(
		({ extension, stem }) =>
			allows(extension, file) &&
			file.forms.some((form) => form.endsWith(`/${stem.slice(stem.lastIndexOf("/") + 1)}`)),
	);

/**
 * The parts of a manifest that can be paths: each word, also inside a command, and each whole
 * string, because a path can have a space.
 */
const readTokens = (text: string) =>
	[
		...(text.includes("\\") ? [text, unescaped(text)] : [text]).flatMap((source) =>
			source.split(/[\s"'`,;=&|()<>]+/),
		),
		...Array.from(text.matchAll(/"((?:[^"\\\n]|\\.)*)"/g), ([, string = ""]) =>
			unescaped(string),
		).flatMap((string) => [string, ...wordsOf(string)]),
	].flatMap((token) => (token === "" ? [] : spellingsOf(token)));

let latestTokens: { readonly text: string; readonly tokens: ReadonlyArray<string> } | undefined;

/** The different parts of a manifest or of another JSON file. It keeps the last result. */
export const tokensOf = (text: string) => {
	if (latestTokens?.text !== text)
		latestTokens = { text, tokens: [...new Set(readTokens(text))] };

	return latestTokens.tokens;
};

const valuesOf = (value: unknown): ReadonlyArray<string> => {
	if (typeof value === "string") return [value];

	return Array.isArray(value) || Predicate.isObject(value)
		? Object.values(value).flatMap(valuesOf)
		: [];
};

const keysOf = (value: unknown): ReadonlyArray<string> => {
	if (Array.isArray(value)) return value.flatMap(keysOf);

	return Predicate.isObject(value)
		? Object.entries(value).flatMap(([key, entry]) => [key, ...keysOf(entry)])
		: [];
};

/**
 * The parts of a JSON file that look like a path or like a private name, also in a key or in a
 * longer string. A module can load each one that leads to a file.
 */
export const pathsInJson = (text: string) =>
	[...new Set(tokensOf(text))].filter((token) => isRelative(token) || token.startsWith("#"));

/**
 * The strings of a JSON file. They count as strings of the module that loads the file. Most keys
 * of a manifest are names, so only a key with a slash or an extension is among them.
 */
export const literalsInJson = (path: string, text: string): ReadonlyArray<Literal> => {
	let parsed: unknown;

	try {
		parsed = JSON.parse(withoutByteOrderMark(text));
	} catch {
		return [];
	}

	const own =
		isPackageManifest(path) && Predicate.hasProperty(parsed, "name") ? parsed.name : undefined;

	const values = new Set(valuesOf(parsed));
	const keys = new Set(
		keysOf(parsed).filter(
			(key) => !isPackageManifest(path) || /[\\/]|\.(?:[cm]?[jt]sx?|json)$/i.test(key),
		),
	);

	const strings = new Set([...values, ...keys]);

	const whole = Array.from(strings, (value) => ({
		text: value,
		position: "other" as const,
		isErased: false,
		// These do not have to load: a pattern, a declaration file, the name of the package itself,
		// and a key of a manifest.
		isPart:
			value.includes("*") ||
			isDeclarationFile(value) ||
			value === own ||
			(isPackageManifest(path) && !values.has(value)),
	}));

	return [...whole, ...pathsInCommands([...strings].filter(isCommand))];
};

/** What the wildcard `*` of an absolute path stands for in the path of a file, if it fits. */
export const captureOf = (target: string, file: Named) => {
	const { extension, stem } = split(target);

	if (!allows(extension, file)) return undefined;

	const [start = "", ...rest] = stem
		.split("*")
		.map((part) => part.replace(/[\\^$.|?+()[\]{}]/g, String.raw`\$&`));
	const pattern = new RegExp(
		`^${start}${rest.map((part, index) => `${index === 0 ? "(.+)" : String.raw`\1`}${part}`).join("")}$`,
	);

	for (const form of file.forms) {
		const match = pattern.exec(form);

		if (match !== null) return match[1] ?? "";
	}

	return undefined;
};

/**
 * Whether a manifest names a file. Its paths start at its own directory. A command in a
 * script can start elsewhere, so a longer path also counts by its end.
 */
export const manifestNames = (
	text: string,
	path: string,
	{
		absolute,
		canonical,
		localOf,
	}: {
		readonly absolute: (path: string) => string;
		readonly canonical: (path: string) => string;
		/** The path from the root for an absolute path in the workspace. */
		readonly localOf: (path: string) => string | undefined;
	},
	file: Named,
) => {
	const directory = ReleaseSource.dirname(path);

	// An escape can stand for a capital letter, so fold the case last.
	return tokensOf(text)
		.map(canonical)
		.some((token) => {
			if (isExternal(token)) return false;

			const target = absolute(localOf(token) ?? ReleaseSource.join(directory, token));

			// In a config, a wildcard with more text beside it can give a file another name. For
			// a package, analysis knows the names.
			if (token.includes("*"))
				return (
					!isPackageManifest(path) &&
					/^[^*]*(?:[^*/]\*|\*[^*./])[^*/]*$/.test(token) &&
					captureOf(target, file) !== undefined
				);

			return (
				(namesFile(token) &&
					splitsOf(target).some(
						({ extension, stem }) =>
							allows(extension, file) && file.forms.includes(stem),
					)) ||
				splitsOf(tailOf(token)).some(
					({ extension, stem }) =>
						stem.includes("/") &&
						allows(extension, file) &&
						file.forms.some((form) => form.endsWith(`/${stem}`)),
				)
			);
		});
};
