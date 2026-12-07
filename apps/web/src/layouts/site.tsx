import { Link, linkOptions } from "@tanstack/react-router";
import { HomeLayout } from "fumadocs-ui/layouts/home";

import type { PropsWithChildren } from "react";

import { siteConfig } from "@/configs/site";
import { baseOptions } from "./base";

// The feed and llms.txt are server routes, so they load as documents.
const footerLinks = linkOptions([
	{ to: "/docs/$", params: { _splat: "" }, children: "Docs" },
	{ to: "/changelog", children: "Changelog" },
	{ to: "/blog", children: "Blog" },
	{ to: "/blog/rss.xml", reloadDocument: true, children: "RSS" },
	{ to: "/llms.txt", reloadDocument: true, children: "llms.txt" },
	{ to: "/about", children: "About" },
	{ to: "/privacy", children: "Privacy" },
	{ to: "/contact", children: "Contact" },
]);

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
								<li key={link.to}>
									<Link
										className={"transition-colors hover:text-foreground"}
										{...link}
									/>
								</li>
							))}
							<li>
								<a
									className={"transition-colors hover:text-foreground"}
									href={siteConfig.repositoryUrl}
								>
									GitHub
								</a>
							</li>
						</ul>
					</nav>
				</div>
			</footer>
		</HomeLayout>
	);
}
