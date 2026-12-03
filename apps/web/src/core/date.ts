const longDate = new Intl.DateTimeFormat("en-US", {
	year: "numeric",
	month: "long",
	day: "numeric",
	timeZone: "UTC",
});

/** Formats an ISO 8601 date such as `2026-11-28` the same way on the server and in the browser. */
export function formatDate(date: string): string {
	return longDate.format(new Date(`${date}T00:00:00Z`));
}
