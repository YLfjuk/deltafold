import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";

import type { PropsWithChildren } from "react";

import { envConfig } from "@/configs/env";
import { iconByEnv, siteConfig } from "@/configs/site";
import { RootLayout } from "@/layouts/root";
import { Devtools } from "@/lib/devtools";
import { seo } from "@/lib/seo";

import appCss from "@/styles/app.css?url";

export const Route = createRootRoute({
	head: () =>
		seo({
			title: siteConfig.name,
			description: siteConfig.description,
			meta: [
				{ charSet: "utf-8" },
				{ name: "viewport", content: "width=device-width, initial-scale=1" },
			],
			links: [
				{ rel: "stylesheet", href: appCss },
				{ rel: "icon", type: "image/svg+xml", href: iconByEnv[envConfig.deployment] },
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
				<RootLayout>{children}</RootLayout>
				<Devtools />
				<Scripts />
			</body>
		</html>
	);
}
