import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";
import { RootProvider } from "fumadocs-ui/provider/tanstack";

import type { PropsWithChildren } from "react";

import { siteConfig } from "@/configs/site";
import { Devtools } from "@/lib/devtools";
import { seo } from "@/lib/seo";

import appCss from "@/styles/app.css?url";

export const Route = createRootRoute({
	head: () => {
		// Defaults for pages without their own head. Pages replace the title and tags.
		const head = seo({ title: siteConfig.name, description: siteConfig.description });
		return {
			...head,
			meta: [
				{ charSet: "utf-8" },
				{ name: "viewport", content: "width=device-width, initial-scale=1" },
				...head.meta,
			],
			links: [
				{ rel: "stylesheet", href: appCss },
				{ rel: "icon", type: "image/svg+xml", href: "/icon.svg" },
				...head.links,
			],
		};
	},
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
