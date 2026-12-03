import { HotkeysProvider, useHotkey } from "@tanstack/react-hotkeys";
import { Link, notFound } from "@tanstack/react-router";
import type * as PageTree from "fumadocs-core/page-tree";
import { Banner } from "fumadocs-ui/components/banner";
import { useSidebar } from "fumadocs-ui/components/sidebar/base";
import { buttonVariants } from "fumadocs-ui/components/ui/button";
import { DocsLayout, useNotebookLayout } from "fumadocs-ui/layouts/notebook";
import {
	DocsBody,
	DocsDescription,
	DocsPage,
	DocsTitle,
	MarkdownCopyButton,
} from "fumadocs-ui/layouts/notebook/page";
import { LinkItem } from "fumadocs-ui/layouts/shared";
import { FileText, PanelLeft } from "lucide-react";

import { Suspense, use } from "react";

import { baseOptions } from "@/layouts/base";
import { getMDXComponents, packageTab, source } from "@/lib/docs";
import type { Release } from "@/lib/docs";

/** The scope of the docs hotkeys. */
export const docsHotkeyScope = "docs";

type DocsProps = {
	slugs: string[];
	/** Set on `next` pages once the package has a published version. */
	release: Release | undefined;
	pageTree: PageTree.Root;
	markdownUrl: string;
};

export function Docs(props: DocsProps) {
	const { slugs, release, pageTree, markdownUrl } = props;
	const base = baseOptions();

	return (
		<HotkeysProvider scope={docsHotkeyScope}>
			{release && (
				<Banner>
					<p>
						You are reading docs for unreleased changes.{" "}
						<Link className={"font-medium underline"} to={release.url}>
							Read the {release.version} docs
						</Link>
					</p>
				</Banner>
			)}
			<DocsLayout
				{...base}
				links={[
					...(base.links ?? []),
					{
						type: "custom",
						on: "menu",
						children: <div aria-hidden className={"mt-2 border-t"} />,
					},
				]}
				slots={{ header: DocsHeader }}
				tabs={{ transform: packageTab }}
				tree={pageTree}
			>
				<Suspense>
					<Content slugs={slugs} markdownUrl={markdownUrl} />
				</Suspense>
			</DocsLayout>
		</HotkeysProvider>
	);
}

/**
 * Docs top bar matching the rest of the site: global links on the left, search, theme
 * switch, and repository icon on the right.
 */
function DocsHeader() {
	const { slots, navItems, isNavTransparent, props } = useNotebookLayout();
	const {
		open: isSidebarOpen,
		collapsed: isSidebarCollapsed,
		setCollapsed: setSidebarCollapsed,
		mode: sidebarMode,
	} = useSidebar();
	const isCollapsible = props.sidebar.collapsible ?? true;

	// Fumadocs listens for Mod+B on window. This hotkey listens on document and stops the
	// event there, so the sidebar toggles once.
	useHotkey("Mod+B", () => setSidebarCollapsed((isCollapsed) => !isCollapsed), {
		enabled: isCollapsible && sidebarMode === "full",
		meta: { name: "Toggle sidebar" },
		requireReset: true,
	});
	const mainLinks = navItems.flatMap((item) =>
		item.type === undefined || item.type === "main" || item.type === "button" ? item : [],
	);
	const iconLinks = navItems.flatMap((item) => (item.type === "icon" ? item : []));

	return (
		<header
			id={"nd-subnav"}
			data-transparent={isNavTransparent && !isSidebarOpen}
			className={
				"docs-header sticky z-10 flex flex-col backdrop-blur-sm transition-colors data-[transparent=false]:bg-background/80"
			}
		>
			<div
				data-header-body={""}
				className={"flex h-14 items-center gap-4 border-b px-4 md:px-6"}
			>
				<div className={"flex items-center gap-4"}>
					{isCollapsible && slots.sidebar ? (
						// Shown only while the sidebar is collapsed, so it always expands it.
						<slots.sidebar.collapseTrigger
							aria-label={"Expand sidebar"}
							className={buttonVariants({
								color: "ghost",
								size: "icon-sm",
								className:
									"-ms-1.5 text-muted-foreground data-[collapsed=false]:hidden max-md:hidden",
							})}
						>
							<PanelLeft aria-hidden className={"size-4"} />
						</slots.sidebar.collapseTrigger>
					) : null}
					{slots.navTitle ? (
						<slots.navTitle
							className={"inline-flex items-center gap-2.5 font-semibold md:hidden"}
						/>
					) : null}
					{/* With the sidebar collapsed on tablets, these links are the way to the rest of the site. */}
					<div
						data-collapsed={isSidebarCollapsed}
						className={
							"hidden items-center gap-6 lg:flex md:data-[collapsed=true]:flex"
						}
					>
						{mainLinks.map((item) => (
							<LinkItem
								key={item.url}
								className={
									"text-sm text-muted-foreground transition-colors hover:text-foreground data-[active=true]:text-primary"
								}
								item={item}
							>
								{item.text}
							</LinkItem>
						))}
					</div>
				</div>
				<div className={"ms-auto flex items-center gap-2"}>
					{slots.searchTrigger ? (
						<slots.searchTrigger.full
							hideIfDisabled
							className={"my-auto hidden w-60 md:inline-flex"}
						/>
					) : null}
					{slots.themeSwitch ? (
						<div className={"hidden md:flex"}>
							<slots.themeSwitch />
						</div>
					) : null}
					{iconLinks.map((item) => (
						<LinkItem
							key={item.url}
							aria-label={item.label}
							className={buttonVariants({
								color: "ghost",
								size: "icon-sm",
								className: "hidden text-muted-foreground lg:inline-flex",
							})}
							item={item}
						>
							{item.icon}
						</LinkItem>
					))}
					<div className={"flex items-center md:hidden"}>
						{slots.searchTrigger ? (
							<slots.searchTrigger.sm hideIfDisabled className={"p-2"} />
						) : null}
						{slots.sidebar ? (
							<slots.sidebar.trigger
								className={buttonVariants({
									color: "ghost",
									size: "icon-sm",
									className: "-me-1.5 p-2",
								})}
							>
								<PanelLeft aria-hidden className={"size-4"} />
							</slots.sidebar.trigger>
						) : null}
					</div>
				</div>
			</div>
		</header>
	);
}

type ContentProps = {
	slugs: string[];
	markdownUrl: string;
};

function Content(props: ContentProps) {
	const { slugs, markdownUrl } = props;

	const page = source.getPage(slugs);
	if (!page) throw notFound();

	const { toc } = use(page.data.load());
	const MDX = page.data.body;

	return (
		<DocsPage toc={toc}>
			<DocsTitle>{page.data.title}</DocsTitle>
			<DocsDescription>{page.data.description}</DocsDescription>
			<div className={"-mt-4 flex flex-row items-center gap-2 border-b pb-6"}>
				<MarkdownCopyButton markdownUrl={markdownUrl} />
				<a
					className={buttonVariants({
						color: "secondary",
						size: "sm",
						className: "gap-2",
					})}
					href={markdownUrl}
				>
					<FileText aria-hidden className={"size-3.5"} />
					View Markdown
				</a>
			</div>
			<DocsBody>
				<MDX components={getMDXComponents()} />
			</DocsBody>
		</DocsPage>
	);
}
