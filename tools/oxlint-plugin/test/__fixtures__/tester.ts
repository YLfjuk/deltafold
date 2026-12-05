import { fileURLToPath } from "node:url";

import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vite-plus/test";

RuleTester.describe = describe;
RuleTester.it = it;

export const tester = new RuleTester();

/** A file of the `@fixture/widgets` package. */
export const widgets = (path: string) => fileURLToPath(new URL(`widgets/${path}`, import.meta.url));
