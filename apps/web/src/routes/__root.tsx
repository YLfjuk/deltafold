import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";
import { RootProvider } from "fumadocs-ui/provider/tanstack";

import type { PropsWithChildren } from "react";

import { Devtools } from "@/lib/devtools";
import { rootSeo } from "@/lib/seo";

import appCss from "@/styles/app.css?url";

export const Route = createRootRoute({
	head: () => rootSeo(appCss),
	shellComponent: RootDocument,
});

/**
 * Toggles the theme on D. The file tree and editor type inside shadow roots, so check the
 * element the key was typed in, not the shadow host the window sees.
 */
function isThemeHotkey(event: KeyboardEvent) {
	if (event.key.toLowerCase() !== "d" || event.metaKey || event.ctrlKey || event.altKey) {
		return false;
	}

	const [target] = event.composedPath();

	if (!(target instanceof HTMLElement)) return true;

	return !target.isContentEditable && !["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function RootDocument(props: PropsWithChildren) {
	const { children } = props;

	return (
		<html suppressHydrationWarning lang={"en"}>
			<head>
				<HeadContent />
			</head>
			<body className={"flex min-h-screen flex-col"}>
				<RootProvider theme={{ hotKey: isThemeHotkey }}>{children}</RootProvider>
				<Devtools />
				<Scripts />
			</body>
		</html>
	);
}
