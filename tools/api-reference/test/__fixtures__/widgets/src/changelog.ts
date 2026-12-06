/**
 * Text formatting for widget changelogs.
 *
 * @packageDocumentation
 */

/**
 * Formats a `Record<string, number>` as text, such as {a: 1} or <b>.
 *
 * @since @next
 */
export const format = (counts: Readonly<Record<string, number>>): string =>
	Object.entries(counts)
		.map(([name, count]) => `${name}: ${count}`)
		.join("\n");
