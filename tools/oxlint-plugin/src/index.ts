import { definePlugin } from "@oxlint/plugins";

import { noPackageNameLiteral } from "./no-package-name-literal.ts";
import { packageConfig } from "./package-config.ts";
import { suppressionReason } from "./suppression-reason.ts";
import { tagName } from "./tag-name.ts";

// oxlint-disable-next-line import/no-default-export -- Oxlint reads the default export
export default definePlugin({
	meta: { name: "deltafold" },
	rules: {
		"no-package-name-literal": noPackageNameLiteral,
		"package-config": packageConfig,
		"suppression-reason": suppressionReason,
		"tag-name": tagName,
	},
});
