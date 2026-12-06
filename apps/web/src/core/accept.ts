/**
 * Matches an `Accept` header that lists `text/markdown` with a quality above zero. The Vercel
 * routes use the same pattern, so it stays a plain string that both runtimes compile.
 */
export const markdownAccept = String.raw`(?:^|,)\s*text/markdown\s*(?:;(?!\s*q\s*=\s*0(?:\.0*)?\s*(?:[;,]|$))[^;,]*)*(?:,|$)`;

const markdownAcceptPattern = new RegExp(markdownAccept);

export function acceptsMarkdown(accept: string | null): boolean {
	return accept !== null && markdownAcceptPattern.test(accept.toLowerCase());
}
