import { Effect } from "effect";

import { CompilerUnavailable } from "../compiler.ts";

export const request = <A>(send: () => Promise<A>) =>
	Effect.tryPromise({ try: send, catch: (cause) => new CompilerUnavailable({ cause }) });
