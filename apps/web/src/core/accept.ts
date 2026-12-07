/** Matches `word` in any letter case, since Vercel's header patterns take no flags. */
function caseless(word: string): string {
	return word.replaceAll(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
}

/**
 * Matches an `Accept` header that lists `text/markdown` with a quality above zero. HTTP media
 * types and parameter names ignore case. The Vercel routes use the same pattern, so it stays
 * a plain string that both runtimes compile.
 */
export const markdownAccept = String.raw`(?:^|,)\s*${caseless("text")}/${caseless("markdown")}\s*(?:;(?!\s*[qQ]\s*=\s*0(?:\.0*)?\s*(?:[;,]|$))[^;,]*)*(?:,|$)`;

const markdownAcceptPattern = new RegExp(markdownAccept);

export function acceptsMarkdown(accept: string | null): boolean {
	return accept !== null && markdownAcceptPattern.test(accept);
}
