import type { History } from "deltafold";
import { routePolicies } from "./guide";
import type { GuidePackage } from "./packages";
import { findGuidePackage, guidePackages, versionsOf } from "./packages";

export type Selection = {
	readonly package: string;
	readonly from: string;
	readonly to: string;
	readonly policy?: History.RoutePolicy;
	readonly route?: string;
};

/** Selection values as a URL carries them, before they are checked. */
export type SelectionInput = {
	readonly package?: string;
	readonly from?: string;
	readonly to?: string;
	readonly policy?: string;
	readonly route?: string;
};

const inputKeys = ["package", "from", "to", "policy", "route"] as const;

/**
 * Reads selection values from parsed URL search params. The router decodes JSON, such as
 * `policy=false` or a repeated key, so other values are turned back into text for
 * `parseSelection` to report.
 */
export function selectionInput(search: Readonly<Record<string, unknown>>): SelectionInput {
	const input: { -readonly [Key in keyof SelectionInput]: string } = {};

	for (const key of inputKeys) {
		const value = search[key];

		if (value !== undefined) {
			input[key] = typeof value === "string" ? value : JSON.stringify(value);
		}
	}

	return input;
}

export type ParsedSelection = {
	readonly entry: GuidePackage;
	readonly selection: Selection;
	/** One sentence for each value that was replaced because the calculator does not know it. */
	readonly notices: ReadonlyArray<string>;
};

/**
 * Checks URL values against the packages, their versions, and the route policies. An
 * unknown value is replaced with its default and reported in `notices`. A route is kept
 * as given, because the resolver lists the candidates when none matches.
 */
export function parseSelection(input: SelectionInput): ParsedSelection {
	const notices: Array<string> = [];
	const found = input.package === undefined ? undefined : findGuidePackage(input.package);
	const entry = found ?? guidePackages[0];

	if (input.package !== undefined && found === undefined) {
		notices.push(`Unknown package "${input.package}". Showing ${entry.package.name}.`);
	}

	const versions = versionsOf(entry);
	const version = (value: string | undefined, fallback: string) => {
		if (value === undefined || versions.includes(value)) return value ?? fallback;

		notices.push(
			`${entry.package.name} has no version "${value}". Showing ${fallback} instead.`,
		);
		return fallback;
	};
	const from = version(input.from, versions[0] ?? "");
	const to = version(input.to, versions.at(-1) ?? "");
	const policy = routePolicies.find((candidate) => candidate === input.policy);

	if (input.policy !== undefined && policy === undefined) {
		notices.push(`Unknown route policy "${input.policy}". Showing no policy.`);
	}

	return {
		entry,
		selection: {
			package: entry.id,
			from,
			to,
			...(policy === undefined ? {} : { policy }),
			...(input.route === undefined ? {} : { route: input.route }),
		},
		notices,
	};
}
