import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";

import type { PropsWithChildren } from "react";

import { envConfig } from "@/configs/env";
import { siteConfig } from "@/configs/site";
import { RootLayout } from "@/layouts/root";
import { Devtools } from "@/lib/devtools";
import { seo } from "@/lib/seo";

import appCss from "@/styles/app.css?url";

const iconByEnv = {
	development: "/icon-development.svg",
	preview: "/icon-preview.svg",
	production: "/icon.svg",
} as const;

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
				{ rel: "icon", type: "image/svg+xml", href: iconByEnv[envConfig.deployment] },
				...head.links,
			],
		};
	},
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
				<RootLayout>{children}</RootLayout>
				<Devtools />
				<Scripts />
			</body>
		</html>
	);
}
