/** `keyof` a union has only the keys that every member shares. */
export type KeyOfUnion<U> = U extends unknown ? keyof U : never;

/** Indexing a union directly is an error when one of its members lacks the key. */
export type ValueOfUnion<U, K extends PropertyKey> = U extends unknown
	? K extends keyof U
		? U[K]
		: never
	: never;
