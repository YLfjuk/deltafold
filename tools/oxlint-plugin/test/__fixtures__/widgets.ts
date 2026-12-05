import { fileURLToPath } from "node:url";

/** A file of the `@fixture/widgets` package. */
export const widgets = (path: string) => fileURLToPath(new URL(`widgets/${path}`, import.meta.url));
