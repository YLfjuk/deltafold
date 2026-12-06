import { regex } from "arkregex";
import { Duration, Option } from "effect";

const units = {
	d: "days",
	h: "hours",
	m: "minutes",
	s: "seconds",
	ms: "millis",
	ns: "nanos",
} as const satisfies Record<string, Duration.Unit>;

const piece = regex("^(\\d+(?:\\.\\d+)?)(ns|ms|s|m|h|d)$");

/**
 * Reads the compact form that `Duration.format` prints, such as `500ms`, `30s`, `1m 30s`, or
 * `0`.
 */
export const parse = (text: string): Option.Option<Duration.Duration> => {
	const trimmed = text.trim();

	if (trimmed === "0") return Option.some(Duration.zero);

	return Option.all(
		trimmed.split(/\s+/).map((token) => {
			const match = piece.exec(token);

			return match === null
				? Option.none()
				: Duration.fromInput(`${Number(match[1])} ${units[match[2]]}`);
		}),
	).pipe(
		Option.map((pieces) =>
			pieces.reduce((total, next) => Duration.sum(total, next), Duration.zero),
		),
	);
};
