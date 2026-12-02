import { Duration, Option } from "effect";

const units = {
	d: "days",
	h: "hours",
	m: "minutes",
	s: "seconds",
	ms: "millis",
	ns: "nanos",
} as const satisfies Record<string, Duration.Unit>;

const isUnit = (unit: string): unit is keyof typeof units => Object.hasOwn(units, unit);

const whole = /^(?:\d+(?:\.\d+)?(?:ns|ms|[smhd])\s*)+$/;
const piece = /(\d+(?:\.\d+)?)(ns|ms|[smhd])/g;

/**
 * Reads the compact form that `Duration.format` prints, such as `500ms`, `30s`, `1m 30s`, or
 * `0`.
 */
export const parse = (text: string): Option.Option<Duration.Duration> => {
	const trimmed = text.trim();
	if (trimmed === "0") return Option.some(Duration.zero);
	if (!whole.test(trimmed)) return Option.none();

	return Option.some(
		Array.from(trimmed.matchAll(piece))
			.flatMap(([, amount, unit]) =>
				amount !== undefined && unit !== undefined && isUnit(unit)
					? Option.toArray(Duration.fromInput(`${Number(amount)} ${units[unit]}`))
					: [],
			)
			.reduce((total, next) => Duration.sum(total, next), Duration.zero),
	);
};
