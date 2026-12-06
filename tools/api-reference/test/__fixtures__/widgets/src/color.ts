/**
 * The color names, as a value beside the type.
 *
 * @since 1.3.0
 */
export const Color = { names: ["red", "green"] } as const;

/**
 * A color name.
 *
 * @since 1.3.0
 */
export type Color = (typeof Color.names)[number];
