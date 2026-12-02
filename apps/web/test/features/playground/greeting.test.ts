import { describe, expect, it } from "vite-plus/test";

import { bannerColumns, greeting } from "@/features/playground/greeting";

// The visible width of a line, without its color codes.
// oxlint-disable-next-line no-control-regex -- color codes start with the escape character.
const width = (line: string) => line.replaceAll(/\x1b\[[0-9;]*m/g, "").length;

describe("greeting", () => {
	it("fits the wordmark in wide terminals", () => {
		const lines = greeting(bannerColumns).split("\r\n");

		expect(Math.max(...lines.slice(0, 5).map(width))).toBeLessThanOrEqual(bannerColumns);
	});

	it("uses a compact banner that fits a phone-width terminal", () => {
		const banner = greeting(40).split("\r\n").slice(0, 3);

		expect(Math.max(...banner.map(width))).toBeLessThanOrEqual(40);
		expect(banner.join("\n")).toContain("deltafold playground");
	});
});
