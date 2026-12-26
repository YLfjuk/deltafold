import { Equal } from "effect";
import type { Node } from "typescript/ast";

import type { Areas } from "./areas.ts";
import type { Change, SourceIssue, SourceReason } from "./contract.ts";
import type { Graph } from "./graph.ts";
import type { Reader, Source } from "./reader.ts";
import { locationOf } from "./reader.ts";

/** What the readers of one analysis share. */
export type Context = {
	readonly reader: Reader;
	readonly areas: Areas;
	readonly graph: Graph;
	/** Every change read so far, by key. */
	readonly changes: Map<string, Change>;
	readonly report: (
		source: Source,
		node: Node,
		reason: SourceReason,
		message: string,
		subjects?: ReadonlyArray<string>,
	) => void;
};

/** Adds each problem once, although two packages can select the same broken change. */
export const reportTo =
	(issues: Array<SourceIssue>): Context["report"] =>
	(source, node, reason, message, subjects = []) => {
		const issue = { reason, message, subjects, location: locationOf(source, node) };

		if (!issues.some((other) => Equal.equals(other, issue))) issues.push(issue);
	};
