/**
 * A widget with an id.
 *
 * @since 1.0.0
 */
export type Widget<A = never> = {
	readonly id: string;
	readonly value: A;
};

/**
 * Makes a widget.
 *
 * @example
 * ```ts
 * const widget = Widget.make("a", { value: 1 });
 * ```
 *
 * @since 1.0.0
 */
export const make = <A = never>(id: string, options: { readonly value: A }): Widget<A> => ({
	id,
	value: options.value,
});

/**
 * The widget kind, as a value beside the type.
 *
 * @since 1.0.0
 */
export const Widget = { kind: "widget" } as const;
