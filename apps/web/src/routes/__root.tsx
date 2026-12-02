import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";
import { RootProvider } from "fumadocs-ui/provider/tanstack";

import type { PropsWithChildren } from "react";

import { siteConfig } from "@/configs/site";
import { searchHotkeyLabels, SiteHotkeys } from "@/features/hotkeys";
import { Devtools } from "@/lib/devtools";

import appCss from "@/styles/app.css?url";

export const Route = createRootRoute({
	head: () => ({
		meta: [
			{ charSet: "utf-8" },
			{ name: "viewport", content: "width=device-width, initial-scale=1" },
			{ title: siteConfig.name },
		],
		links: [
			{ rel: "stylesheet", href: appCss },
			{ rel: "icon", type: "image/svg+xml", href: "/icon.svg" },
		],
	}),
	shellComponent: RootDocument,
});

function RootDocument(props: PropsWithChildren) {
	const { children } = props;

	return (
		<html suppressHydrationWarning lang={"en"}>
			<head>
				<HeadContent />
			</head>
			<body className={"flex min-h-screen flex-col"}>
				{/* The site registers the theme and search hotkeys itself. */}
				<RootProvider search={{ hotKey: searchHotkeyLabels }} theme={{ hotKey: false }}>
					<SiteHotkeys>{children}</SiteHotkeys>
				</RootProvider>
				<Devtools />
				<Scripts />
			</body>
		</html>
	);
}
