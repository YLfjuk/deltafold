import { Predicate, Result } from "effect";

import type { Manifest, RangeEdit, VersionEdit } from "../adapter.ts";
import { DependencyKind } from "../dependency.ts";

const fields = [
	["dependencies", DependencyKind.Prod],
	["peerDependencies", DependencyKind.Peer],
	["optionalDependencies", DependencyKind.Optional],
	["devDependencies", DependencyKind.Dev],
] as const;

export const manifestKinds: ReadonlyArray<DependencyKind> = fields.map(([, kind]) => kind);

export const readManifest = (text: string): Result.Result<Manifest, string> => {
	let parsed: unknown;

	try {
		parsed = JSON.parse(text);
	} catch {
		return Result.fail("it is not valid JSON");
	}

	if (!Predicate.isObject(parsed)) return Result.fail("it is not a JSON object");

	const record: { readonly [key: string]: unknown } = parsed;
	const requirements = fields.flatMap(([field, kind]) => {
		const value = record[field];

		if (!Predicate.isObject(value)) return [];

		return Object.entries(value).flatMap(([dependency, range]) =>
			typeof range === "string" ? { kind, dependency, range } : [],
		);
	});

	return Result.succeed({
		name: typeof record.name === "string" ? record.name : undefined,
		version: typeof record.version === "string" ? record.version : undefined,
		private: record.private === true,
		requirements,
	});
};

type Frame = {
	readonly object: boolean;
	readonly path: ReadonlyArray<string>;
	key: string | undefined;
	expectKey: boolean;
};

/**
 * Finds the string value at a key path in JSON text, such as `["version"]` or
 * `["dependencies", "@acme/widgets"]`, counting from the top-level object. Nested
 * properties with the same name are never matched. Returns the span inside the quotes.
 */
const locate = (text: string, path: ReadonlyArray<string>) => {
	const stack: Array<Frame> = [];
	const here = (): ReadonlyArray<string> => {
		const top = stack.at(-1);

		if (top === undefined) return [];

		return top.key === undefined ? top.path : [...top.path, top.key];
	};

	for (let index = 0; index < text.length; index++) {
		const char = text[index];

		if (char === '"') {
			let end = index + 1;

			while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;

			if (end >= text.length) return undefined;

			let value: unknown;

			try {
				value = JSON.parse(text.slice(index, end + 1));
			} catch {
				return undefined;
			}

			const top = stack.at(-1);

			if (typeof value === "string" && top?.object === true && top.expectKey) {
				top.key = value;
				top.expectKey = false;
			} else if (typeof value === "string") {
				const keys = here();

				if (
					keys.length === path.length &&
					keys.every((key, position) => key === path[position])
				) {
					return { value, start: index + 1, end };
				}
			}

			index = end;
		} else if (char === "{" || char === "[") {
			stack.push({
				object: char === "{",
				path: char === "{" ? here() : [...here(), "[]"],
				key: undefined,
				expectKey: char === "{",
			});
		} else if (char === "}" || char === "]") {
			stack.pop();
		} else if (char === ",") {
			const top = stack.at(-1);

			if (top?.object === true) {
				top.key = undefined;
				top.expectKey = true;
			}
		}
	}

	return undefined;
};

const replace = (
	text: string,
	path: ReadonlyArray<string>,
	{ from, to }: VersionEdit,
	valueIn: (manifest: Manifest) => string | undefined,
): Result.Result<string, string> => {
	const found = locate(text, path);

	if (found?.value !== from) {
		return Result.fail(
			`${path.join(" > ")} is ${found === undefined ? "missing" : `"${found.value}"`}, not "${from}"`,
		);
	}

	const edited = `${text.slice(0, found.start)}${JSON.stringify(to).slice(1, -1)}${text.slice(found.end)}`;

	// JSON.parse keeps the last of several equal keys, and `locate` finds the first.
	return Result.flatMap(readManifest(edited), (manifest) =>
		valueIn(manifest) === to
			? Result.succeed(edited)
			: Result.fail(`${path.join(" > ")} appears more than once`),
	);
};

export const setVersion = (text: string, edit: VersionEdit): Result.Result<string, string> =>
	replace(text, ["version"], edit, ({ version }) => version);

export const setRange = (
	text: string,
	{ dependency, kind, ...edit }: RangeEdit,
): Result.Result<string, string> => {
	const field = fields.find(([, candidate]) => candidate === kind)?.[0];

	return field === undefined
		? Result.fail(`package.json has no field for "${kind}" dependencies`)
		: replace(
				text,
				[field, dependency],
				edit,
				({ requirements }) =>
					requirements.find(
						(entry) => entry.kind === kind && entry.dependency === dependency,
					)?.range,
			);
};
