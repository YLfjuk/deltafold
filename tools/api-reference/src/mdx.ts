/**
 * Escapes prose for MDX, where `{` opens an expression and `<` opens JSX. Pass code spans
 * and fenced blocks through unchanged.
 */
export const escapeText = (text: string) => text.replace(/[\\{}<>]/g, (char) => `\\${char}`);

/** A fenced code block whose fence is longer than any backtick run in the code. */
export const codeBlock = (code: string, language = "ts") => {
	const longest = Math.max(0, ...Array.from(code.matchAll(/`+/g), ([run]) => run.length));
	const fence = "`".repeat(Math.max(3, longest + 1));

	return `${fence}${language}\n${code}\n${fence}`;
};

/** An inline code span that survives backticks in the code. */
export const inlineCode = (code: string) => {
	const longest = Math.max(0, ...Array.from(code.matchAll(/`+/g), ([run]) => run.length));
	const ticks = "`".repeat(longest + 1);
	const padding = code.startsWith("`") || code.endsWith("`") ? " " : "";

	return `${ticks}${padding}${code}${padding}${ticks}`;
};

/** YAML frontmatter. JSON strings are valid YAML double-quoted scalars. */
export const frontmatter = (fields: Readonly<Record<string, string>>) =>
	[
		"---",
		...Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
		"---",
	].join("\n");

/** Joins blocks with blank lines and ends the file with one LF. */
export const document = (blocks: ReadonlyArray<string>) =>
	`${blocks
		.filter((block) => block !== "")
		.join("\n\n")
		.replace(/\r\n?/g, "\n")}\n`;
