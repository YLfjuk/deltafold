import { Buffer } from "node:buffer";
import childProcess from "node:child_process";

import { Schema } from "effect";
import type { AsyncTransport } from "typescript/async/transport";

import { findExecutable } from "./executable.ts";

const Response = Schema.fromJsonString(
	Schema.Struct({
		id: Schema.Finite,
		result: Schema.optional(Schema.Unknown),
		error: Schema.optional(Schema.Struct({ message: Schema.String })),
	}),
);
const decodeResponse = Schema.decodeUnknownSync(Response);

const decodeBinary = Schema.decodeUnknownSync(
	Schema.NullishOr(Schema.Struct({ data: Schema.String })),
);

type Pending = {
	readonly resolve: (result: unknown) => void;
	readonly reject: (error: Error) => void;
};

/** Splits a stream of `Content-Length` messages into their bodies. */
export const makeReader = () => {
	let chunks: Array<Uint8Array> = [];
	let size = 0;
	let body: { readonly start: number; readonly end: number } | undefined;

	return (chunk: Uint8Array): ReadonlyArray<string> => {
		const bodies: Array<string> = [];
		chunks.push(chunk);
		size += chunk.length;

		// A large body arrives in many chunks, so join them only when it is complete.
		while (size > 0 && (body === undefined || size >= body.end)) {
			const buffer = Buffer.concat(chunks);
			chunks = [buffer];

			if (body === undefined) {
				const headerEnd = buffer.indexOf("\r\n\r\n");

				if (headerEnd === -1) break;

				const header = buffer.toString("utf8", 0, headerEnd);
				const length = /^Content-Length: *(\d+)$/im.exec(header)?.[1];

				if (length === undefined) throw new Error(`Unexpected message header: ${header}`);

				const start = headerEnd + 4;
				body = { start, end: start + Number(length) };
				continue;
			}

			bodies.push(buffer.toString("utf8", body.start, body.end));
			const rest = buffer.subarray(body.end);
			chunks = [rest];
			size = rest.length;
			body = undefined;
		}

		return bodies;
	};
};

/**
 * Starts the compiler as a child process. TypeScript's own client leaves a request pending
 * forever when that process exits. Here an exit rejects every pending and later request.
 */
export const start = async (cwd: string): Promise<AsyncTransport> => {
	const child = childProcess.spawn(await findExecutable(), ["--api", "--async", "--cwd", cwd], {
		stdio: ["pipe", "pipe", "inherit"],
		windowsHide: true,
	});
	const pending = new Map<number, Pending>();
	let lastId = 0;
	let stopped: Error | undefined;

	const stop = (error: Error) => {
		stopped ??= error;

		for (const { reject } of pending.values()) reject(stopped);

		pending.clear();
	};

	const closed = new Promise<void>((resolve) => {
		child.once("error", (cause) => {
			stop(new Error("The TypeScript compiler process failed", { cause }));
			resolve();
		});
		child.once("close", (code, signal) => {
			stop(
				new Error(`The TypeScript compiler stopped with ${signal ?? `exit code ${code}`}`),
			);
			resolve();
		});
	});

	// A broken pipe means the process is stopping, and its exit rejects the requests.
	child.stdin.on("error", () => child.kill("SIGKILL"));

	child.stdout.on("error", (cause) => {
		stop(new Error("Could not read from the TypeScript compiler", { cause }));
		child.kill("SIGKILL");
	});

	const read = makeReader();
	child.stdout.on("data", (chunk) => {
		try {
			for (const body of read(chunk)) {
				const { id, result, error } = decodeResponse(body);
				const request = pending.get(id);
				pending.delete(id);

				if (error === undefined) request?.resolve(result);
				else request?.reject(new Error(error.message));
			}
		} catch (cause) {
			stop(new Error("The TypeScript compiler sent an unreadable response", { cause }));
			child.kill("SIGKILL");
		}
	});

	const send = (method: string, params: string) =>
		new Promise<unknown>((resolve, reject) => {
			if (stopped !== undefined) {
				reject(stopped);

				return;
			}

			const id = ++lastId;
			pending.set(id, { resolve, reject });
			const body = `{"jsonrpc":"2.0","id":${id},"method":${JSON.stringify(method)}${params === "" ? "" : `,"params":${params}`}}`;
			child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
		});

	return {
		request: async (method, payload) => {
			const value = JSON.stringify(await send(method, payload)) ?? "";

			return { value, bytesSent: payload.length, bytesReceived: value.length };
		},
		requestBinary: async (method, payload) => {
			const response = decodeBinary(await send(method, new TextDecoder().decode(payload)));
			const value = Buffer.from(response?.data ?? "", "base64");

			return { value, bytesSent: payload.length, bytesReceived: value.length };
		},
		close: () => {
			child.stdin.end();
			child.kill("SIGKILL");

			return closed;
		},
	};
};
