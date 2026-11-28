import { HomeLayout } from "fumadocs-ui/layouts/home";

import type { PropsWithChildren } from "react";

import { siteConfig } from "@/configs/site";
import { baseOptions } from "./base";

const footerLinks = [
	{ label: "Docs", href: "/docs" },
	{ label: "Changelog", href: "/changelog" },
	{ label: "Blog", href: "/blog" },
	{ label: "RSS", href: "/blog/rss.xml" },
	{ label: "llms.txt", href: "/llms.txt" },
	{ label: "GitHub", href: siteConfig.repositoryUrl },
] as const;

/** The navigation bar, the page, and the footer, for every page outside the docs. */
export function SiteLayout(props: PropsWithChildren) {
	const { children } = props;

	return (
		<HomeLayout {...baseOptions()}>
			<div className={"flex flex-1 flex-col"}>{children}</div>
			<footer className={"border-t bg-card"}>
				<div
					className={
						"mx-auto flex max-w-6xl flex-col gap-3 px-4 py-6 text-sm text-subtle-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6"
					}
				>
					<p>{siteConfig.name} · MIT license</p>
					<nav aria-label={"Footer"}>
						<ul className={"flex flex-wrap gap-x-4 gap-y-1"}>
							{footerLinks.map((link) => (
								<li key={link.href}>
									<a
										className={"transition-colors hover:text-foreground"}
										href={link.href}
									>
										{link.label}
									</a>
								</li>
							))}
						</ul>
					</nav>
				</div>
			</footer>
		</HomeLayout>
	);
}
