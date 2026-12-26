import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";

import { findExecutable } from "../src/node/executable.ts";
import { makeReader } from "../src/node/transport.ts";

const encode = (text: string) => new TextEncoder().encode(text);

const message = (body: string) => `Content-Length: ${encode(body).length}\r\n\r\n${body}`;

describe("findExecutable", () => {
	it.effect("finds the native compiler of the installed typescript package", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const file = yield* Effect.promise(findExecutable);

			expect(file.replaceAll("\\", "/")).toMatch(
				/\/@typescript\/typescript-[\w-]+\/lib\/tsc(\.exe)?$/,
			);
			expect(yield* fs.exists(file)).toBe(true);
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- only this test reads the disk
			Effect.provide(NodeFileSystem.layer),
		),
	);
});

describe("makeReader", () => {
	const bodies = ['{"id":1}', "", '{"text":"é😀"}'];
	const stream = encode(bodies.map(message).join(""));

	it("reads several messages from one chunk", () => {
		expect(makeReader()(stream)).toEqual(bodies);
	});

	it("reads messages split at every byte", () => {
		const read = makeReader();

		expect([...stream].flatMap((byte) => read(Uint8Array.of(byte)))).toEqual(bodies);
	});

	it("rejects output that is not a message", () => {
		expect(() => makeReader()(encode("panic\r\n\r\n"))).toThrow(
			"Unexpected message header: panic",
		);
	});
});
