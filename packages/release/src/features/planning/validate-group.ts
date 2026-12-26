import { issue, PlanError } from "../../foundation/error.ts";
import * as VersionStrategy from "../../foundation/version-strategy.ts";
import { registrationOf } from "./members.ts";
import type { ReleaseGroup } from "./release-group.ts";
import { validateSteps } from "./steps/validate.ts";

/** Throws a `PlanError`. Planning calls this too, because a copied group skips `make`. */
export const validateGroup = (id: string, config: ReleaseGroup["config"]): void => {
	if (id.trim() === "")
		throw new PlanError(issue("GroupId", "A release group needs a stable identifier."));

	if ("pre" in config || "input" in config) {
		throw new PlanError(
			issue(
				"InvalidPre",
				"Strategy input, such as pre, is a per-plan choice and cannot be configured on a group.",
			),
		);
	}

	if (!VersionStrategy.isVersionStrategy(config.versioning?.strategy)) {
		throw new PlanError(
			issue(
				"NotAStrategy",
				"The group's versioning.strategy is not a version strategy. Build strategies with VersionStrategy.make.",
			),
		);
	}

	const { mode, baseline, drift } = config.versioning;

	if (mode === "independent" && (baseline !== undefined || drift !== undefined))
		throw new PlanError(issue("InvalidInput", "Only shared groups can set baseline or drift."));

	if (
		typeof baseline === "object" &&
		"version" in baseline &&
		("select" in baseline || "maxDrift" in baseline)
	)
		throw new PlanError(
			issue(
				"InvalidInput",
				"An explicit baseline cannot also select or limit the starting versions.",
			),
		);

	const names = config.packages.map((member) => {
		const registration = registrationOf(member);
		const setting = registration.versioning;

		if (
			"version" in registration ||
			(setting !== undefined &&
				setting !== "independent" &&
				!VersionStrategy.isVersionStrategy(setting))
		) {
			throw new PlanError(
				issue(
					"NotAStrategy",
					`${registration.package.name}'s setting is not a version strategy. Use versioning with "independent" or a strategy.`,
				),
			);
		}

		return registration.package.name;
	});
	const duplicates = names.filter((name, index) => names.indexOf(name) !== index);

	if (duplicates.length > 0)
		throw new PlanError(issue("DuplicatePackage", "Register each package once.", duplicates));

	validateSteps(id, config.steps ?? [], names);
};
