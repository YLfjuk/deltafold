import { issue, PlanError } from "../../../foundation/error.ts";
import type { Any } from "./step.ts";

const refuse = (where: string, message: string): never => {
	throw new PlanError(issue("InvalidStep", `${where}: ${message}`, [where]));
};

/** Throws a `PlanError` for a step that no plan could run. */
export const validateSteps = (
	group: string,
	steps: ReadonlyArray<Any>,
	members: ReadonlyArray<string>,
	scope?: { readonly where: string },
): void => {
	for (const [index, { operation }] of steps.entries()) {
		const where = `${scope?.where ?? "steps"}[${index}] ${operation.kind}`;

		switch (operation.kind) {
			case "ReleaseStep.each":
			case "ReleaseStep.for": {
				if (scope !== undefined)
					refuse(where, "a step inside each or for cannot choose its own package.");

				if (
					operation.kind === "ReleaseStep.for" &&
					!members.includes(operation.package.name)
				) {
					throw new PlanError(
						issue(
							"OutsideGroup",
							`${where}: group "${group}" does not contain ${operation.package.name}.`,
							[operation.package.name],
						),
					);
				}

				validateSteps(group, operation.steps, members, { where });
				break;
			}

			case "Replace.since": {
				if (scope === undefined)
					refuse(where, "it needs a package. Set package, or put it in each or for.");

				break;
			}

			case "Replace.content": {
				if (operation.match === "") refuse(where, "match cannot be empty.");

				break;
			}

			case "Annotate.metadata":
			case "File.create":
			case "File.transform":
			case "File.rename": {
				break;
			}
		}
	}
};
