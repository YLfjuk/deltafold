import { Link, notFound } from "@tanstack/react-router";
import { cn } from "cn";
import { DocsBody } from "fumadocs-ui/layouts/docs/page";
import { ArrowLeft, ArrowRight, BookOpen, ChevronDown, Rss } from "lucide-react";

import { use } from "react";

import { siteConfig } from "@/configs/site";
import { formatDate } from "@/core/date";
import { Button } from "@/design/button";
import { HingeMark } from "@/design/hinge-mark";
import { blog, blogPosts } from "@/lib/blog";
import { getMDXComponents } from "@/lib/docs";
import { BlogHeaderLines, FacetRule } from "./chrome";

type Props = {
	readonly slug: string;
};

export function BlogPost(props: Props) {
	const { slug } = props;

	const post = blog.getPage([slug]);

	if (!post) throw notFound();

	// The route loader preloads the body, so this does not suspend.
	const { toc } = use(post.data.load());
	const MDX = post.data.body;

	const allPosts = blogPosts();
	const currentIndex = allPosts.findIndex((entry) => entry.url === post.url);
	const newerPost = currentIndex > 0 ? allPosts[currentIndex - 1] : undefined;
	const olderPost =
		currentIndex >= 0 && currentIndex + 1 < allPosts.length
			? allPosts[currentIndex + 1]
			: undefined;

	return (
		<article className={"flex flex-1 flex-col"}>
			<header className={"relative overflow-hidden bg-hero-glow"}>
				<BlogHeaderLines />
				<div
					className={
						"relative mx-auto w-full max-w-5xl px-4 pt-10 pb-12 sm:px-6 lg:pt-12 lg:pb-14"
					}
				>
					<div className={"max-w-3xl"}>
						<Link
							className={
								"inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
							}
							to={"/blog"}
						>
							<ArrowLeft aria-hidden className={"size-4"} />
							All posts
						</Link>

						<div className={"mt-8 flex flex-wrap items-center gap-x-3 gap-y-2"}>
							<span
								aria-hidden
								className={"h-3.5 w-1 shrink-0 rounded-xs bg-fold-upper"}
							/>
							<time
								className={
									"font-mono text-xs font-medium text-primary tabular-nums dark:text-fold-upper"
								}
								dateTime={post.data.date}
							>
								{formatDate(post.data.date)}
							</time>
							<span aria-hidden className={"text-subtle-foreground"}>
								·
							</span>
							<span className={"font-mono text-xs text-muted-foreground"}>
								By {post.data.author}
							</span>
						</div>

						<h1
							className={
								"mt-4 text-3xl font-bold tracking-tight sm:text-4xl lg:text-5xl"
							}
						>
							{post.data.title}
						</h1>
						<p
							className={
								"mt-4 text-lg leading-relaxed text-muted-foreground sm:text-xl"
							}
						>
							{post.data.description}
						</p>
					</div>
				</div>
				<FacetRule />
			</header>

			<div className={"mx-auto w-full max-w-5xl flex-1 px-4 py-12 sm:px-6 lg:py-16"}>
				<div className={"grid gap-12 xl:grid-cols-12"}>
					<div className={"min-w-0 max-w-3xl xl:col-span-9"}>
						{toc.length > 0 ? (
							<details className={"group mb-8 rounded-xl border bg-card xl:hidden"}>
								<summary
									className={
										"flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 font-mono text-xs font-semibold tracking-wider text-muted-foreground uppercase"
									}
								>
									<span className={"inline-flex items-center gap-2"}>
										<span
											aria-hidden
											className={"h-3 w-1 shrink-0 rounded-xs bg-fold-lower"}
										/>
										On this page
									</span>
									<ChevronDown
										aria-hidden
										className={
											"size-4 transition-transform group-open:rotate-180"
										}
									/>
								</summary>
								<ol className={"flex flex-col gap-2 border-t px-4 py-3 text-sm"}>
									{toc.map((item) => (
										<li key={item.url} className={cn(item.depth > 2 && "ps-3")}>
											<a
												className={
													"block text-muted-foreground transition-colors hover:text-foreground"
												}
												href={item.url}
											>
												{item.title}
											</a>
										</li>
									))}
								</ol>
							</details>
						) : null}

						<DocsBody>
							<MDX components={getMDXComponents()} />
						</DocsBody>

						{newerPost || olderPost ? (
							<nav
								aria-label={"Adjacent posts"}
								className={"mt-14 grid gap-4 border-t pt-8 sm:grid-cols-2"}
							>
								{olderPost ? (
									<Link
										className={
											"group flex flex-col gap-1.5 rounded-xl border bg-card p-5 transition-colors hover:border-border-strong hover:bg-accent/50"
										}
										to={"/blog/$slug"}
										params={{ slug: olderPost.slugs.join("/") }}
									>
										<span
											className={
												"inline-flex items-center gap-1 font-mono text-xs text-muted-foreground"
											}
										>
											<ArrowLeft aria-hidden className={"size-3.5"} />
											Previous
										</span>
										<span
											className={
												"font-semibold tracking-tight transition-colors group-hover:text-link"
											}
										>
											{olderPost.data.title}
										</span>
									</Link>
								) : (
									<div />
								)}
								{newerPost ? (
									<Link
										className={
											"group flex flex-col gap-1.5 rounded-xl border bg-card p-5 text-right transition-colors hover:border-border-strong hover:bg-accent/50"
										}
										to={"/blog/$slug"}
										params={{ slug: newerPost.slugs.join("/") }}
									>
										<span
											className={
												"inline-flex items-center justify-end gap-1 font-mono text-xs text-muted-foreground"
											}
										>
											Next
											<ArrowRight aria-hidden className={"size-3.5"} />
										</span>
										<span
											className={
												"font-semibold tracking-tight transition-colors group-hover:text-link"
											}
										>
											{newerPost.data.title}
										</span>
									</Link>
								) : null}
							</nav>
						) : null}

						<footer className={"mt-14 overflow-hidden rounded-xl border bg-card"}>
							<FacetRule />
							<div
								className={
									"flex flex-col gap-5 p-6 sm:flex-row sm:items-center sm:justify-between"
								}
							>
								<div className={"flex items-start gap-3.5"}>
									<HingeMark className={"mt-0.5 size-8 shrink-0"} />
									<div>
										<p className={"text-sm font-semibold"}>
											Published on{" "}
											<time dateTime={post.data.date}>
												{formatDate(post.data.date)}
											</time>{" "}
											by {post.data.author}
										</p>
										<p className={"mt-0.5 text-sm text-muted-foreground"}>
											Explore {siteConfig.name} docs or follow new posts via
											RSS.
										</p>
									</div>
								</div>
								<div className={"flex flex-wrap items-center gap-2.5"}>
									<Button asChild size={"sm"} variant={"outline"}>
										<Link to={"/docs/$"} params={{ _splat: "" }}>
											<BookOpen aria-hidden className={"size-3.5"} />
											Docs
										</Link>
									</Button>
									<Button asChild size={"sm"} variant={"outline"}>
										<Link reloadDocument to={"/blog/rss.xml"}>
											<Rss aria-hidden className={"size-3.5"} />
											RSS
										</Link>
									</Button>
								</div>
							</div>
						</footer>
					</div>

					{toc.length > 0 ? (
						<aside
							aria-label={"On this page"}
							className={"hidden xl:col-span-3 xl:block"}
						>
							<div className={"sticky top-24 max-h-toc overflow-y-auto pe-2"}>
								<p
									className={
										"flex items-center gap-2 font-mono text-xs font-semibold tracking-wider text-muted-foreground uppercase"
									}
								>
									<span
										aria-hidden
										className={"h-3 w-1 shrink-0 rounded-xs bg-fold-lower"}
									/>
									On this page
								</p>
								<ol className={"mt-4 flex flex-col gap-2 border-s ps-4 text-sm"}>
									{toc.map((item) => (
										<li key={item.url} className={cn(item.depth > 2 && "ps-3")}>
											<a
												className={
													"block text-muted-foreground transition-colors hover:text-foreground"
												}
												href={item.url}
											>
												{item.title}
											</a>
										</li>
									))}
								</ol>
							</div>
						</aside>
					) : null}
				</div>
			</div>
		</article>
	);
}
