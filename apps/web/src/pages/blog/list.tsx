import { Link } from "@tanstack/react-router";
import { ArrowRight, Rss } from "lucide-react";

import { blogConfig } from "@/configs/blog";
import { siteConfig } from "@/configs/site";
import { formatDate } from "@/core/date";
import { Button } from "@/design/button";
import { HingeMark } from "@/design/hinge-mark";
import { blogPosts } from "@/lib/blog";
import type { BlogPost } from "@/lib/blog";
import { BlogHeaderLines, FacetRule } from "./chrome";

export function Blog() {
	const posts = blogPosts();
	const [featured, ...archive] = posts;

	return (
		<div className={"flex flex-1 flex-col"}>
			<section className={"relative overflow-hidden border-b bg-hero-glow"}>
				<BlogHeaderLines />
				<div className={"relative mx-auto max-w-5xl px-4 py-14 sm:px-6 lg:py-16"}>
					<div
						className={
							"flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between"
						}
					>
						<div className={"max-w-2xl"}>
							<p
								className={
									"inline-flex items-center gap-2 font-mono text-xs font-medium tracking-wider text-primary uppercase dark:text-fold-upper"
								}
							>
								<span
									aria-hidden
									className={"h-3 w-1 shrink-0 rounded-xs bg-fold-upper"}
								/>
								Journal
							</p>
							<h1 className={"mt-3 text-4xl font-bold tracking-tight sm:text-5xl"}>
								Blog
							</h1>
							<p className={"mt-3 text-lg text-muted-foreground"}>
								{blogConfig.description}
							</p>
						</div>
						<div className={"flex shrink-0 items-center gap-4"}>
							<span
								className={"font-mono text-xs text-muted-foreground tabular-nums"}
							>
								{posts.length} {posts.length === 1 ? "post" : "posts"}
							</span>
							<Button asChild size={"sm"} variant={"outline"}>
								<Link reloadDocument aria-label={"RSS feed"} to={"/blog/rss.xml"}>
									<Rss aria-hidden className={"size-3.5"} />
									RSS feed
								</Link>
							</Button>
						</div>
					</div>
				</div>
			</section>

			<div className={"mx-auto w-full max-w-5xl flex-1 px-4 py-12 sm:px-6 lg:py-16"}>
				{featured ? (
					<section aria-label={"Latest post"}>
						<FeaturedPostCard post={featured} />
					</section>
				) : (
					<div className={"rounded-xl border bg-card p-8 text-center"}>
						<p className={"text-base font-medium"}>No posts published yet.</p>
						<p className={"mt-1 text-sm text-muted-foreground"}>
							Follow the{" "}
							<Link className={"text-link hover:underline"} to={"/changelog"}>
								changelog
							</Link>{" "}
							for package releases.
						</p>
					</div>
				)}

				{archive.length > 0 ? (
					<section aria-label={"Earlier posts"} className={"mt-12"}>
						<div className={"flex items-center justify-between border-b pb-3"}>
							<h2
								className={
									"font-mono text-xs font-semibold tracking-wider text-muted-foreground uppercase"
								}
							>
								Earlier posts
							</h2>
							<span
								className={"font-mono text-xs text-muted-foreground tabular-nums"}
							>
								{archive.length}
							</span>
						</div>
						<ol className={"mt-6 grid gap-4 md:grid-cols-2"}>
							{archive.map((post) => (
								<li key={post.url}>
									<ArchivePostCard post={post} />
								</li>
							))}
						</ol>
					</section>
				) : null}

				<section
					aria-label={"More from deltafold"}
					className={"mt-12 grid gap-4 border-t pt-10 sm:grid-cols-2"}
				>
					<div className={"flex flex-col gap-2 rounded-xl border bg-card p-5"}>
						<h2 className={"flex items-center gap-2 text-sm font-bold"}>
							<span
								aria-hidden
								className={"h-3.5 w-1 shrink-0 rounded-xs bg-fold-upper"}
							/>
							Release timeline
						</h2>
						<p className={"text-sm text-muted-foreground"}>
							Every published release across all {siteConfig.name} packages, collected
							newest first.
						</p>
						<Link
							className={
								"mt-auto inline-flex items-center gap-1 pt-2 text-sm font-medium text-link hover:underline"
							}
							to={"/changelog"}
						>
							Browse changelog
							<ArrowRight aria-hidden className={"size-3.5"} />
						</Link>
					</div>
					<div className={"flex flex-col gap-2 rounded-xl border bg-card p-5"}>
						<h2 className={"flex items-center gap-2 text-sm font-bold"}>
							<span
								aria-hidden
								className={"h-3.5 w-1 shrink-0 rounded-xs bg-fold-lower"}
							/>
							Syndication
						</h2>
						<p className={"text-sm text-muted-foreground"}>
							Read new releases and engineering notes in your feed reader as they
							publish.
						</p>
						<Link
							reloadDocument
							className={
								"mt-auto inline-flex items-center gap-1 pt-2 text-sm font-medium text-link hover:underline"
							}
							to={"/blog/rss.xml"}
						>
							Subscribe via RSS
							<ArrowRight aria-hidden className={"size-3.5"} />
						</Link>
					</div>
				</section>
			</div>
		</div>
	);
}

type PostCardProps = {
	readonly post: BlogPost;
};

function FeaturedPostCard(props: PostCardProps) {
	const { post } = props;
	const slug = post.slugs.join("/");

	return (
		<Link
			className={
				"group relative block overflow-hidden rounded-xl border bg-card transition-colors hover:border-border-strong"
			}
			to={"/blog/$slug"}
			params={{ slug }}
		>
			<FacetRule />
			<div className={"grid gap-8 p-6 sm:p-8 lg:grid-cols-12 lg:items-center lg:p-10"}>
				<div className={"flex flex-col gap-4 lg:col-span-8"}>
					<div className={"flex flex-wrap items-center gap-x-3 gap-y-2"}>
						<span
							className={
								"inline-flex items-center rounded-full bg-primary/10 px-2.5 py-0.5 font-mono text-xs font-medium text-primary ring-1 ring-primary/25 ring-inset"
							}
						>
							Latest
						</span>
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
							{post.data.author}
						</span>
					</div>
					<h2
						className={
							"text-2xl font-bold tracking-tight transition-colors group-hover:text-link sm:text-3xl"
						}
					>
						{post.data.title}
					</h2>
					<p className={"max-w-2xl text-base leading-relaxed text-muted-foreground"}>
						{post.data.description}
					</p>
					<span
						className={
							"mt-1 inline-flex items-center gap-1.5 text-sm font-medium text-link"
						}
					>
						Read article
						<ArrowRight
							aria-hidden
							className={"size-4 transition-transform group-hover:translate-x-0.5"}
						/>
					</span>
				</div>

				<div
					aria-hidden
					className={
						"relative hidden aspect-video flex-col justify-between overflow-hidden rounded-lg border bg-background p-5 bg-hero-glow lg:col-span-4 lg:flex"
					}
				>
					<FeaturedCardLines />
					<div className={"relative flex items-center justify-between"}>
						<HingeMark className={"size-8"} />
						<span
							className={
								"rounded-md border bg-card/80 px-2 py-0.5 font-mono text-xs text-muted-foreground tabular-nums"
							}
						>
							{post.data.date}
						</span>
					</div>
					<div className={"relative flex flex-col gap-1"}>
						<span className={"font-mono text-xs text-primary dark:text-fold-upper"}>
							/blog/{slug}
						</span>
						<span className={"truncate text-sm font-semibold text-foreground"}>
							{post.data.title}
						</span>
					</div>
				</div>
			</div>
		</Link>
	);
}

function ArchivePostCard(props: PostCardProps) {
	const { post } = props;

	return (
		<Link
			className={
				"group flex h-full flex-col gap-3 rounded-xl border bg-card p-6 transition-colors hover:border-border-strong hover:bg-accent/50"
			}
			to={"/blog/$slug"}
			params={{ slug: post.slugs.join("/") }}
		>
			<div className={"flex flex-wrap items-center gap-x-2.5 gap-y-1"}>
				<span aria-hidden className={"h-3 w-1 shrink-0 rounded-xs bg-fold-lower"} />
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
					{post.data.author}
				</span>
			</div>
			<h3
				className={
					"text-lg font-semibold tracking-tight transition-colors group-hover:text-link"
				}
			>
				{post.data.title}
			</h3>
			<p className={"text-sm leading-relaxed text-muted-foreground"}>
				{post.data.description}
			</p>
			<span
				className={
					"mt-auto inline-flex items-center gap-1 pt-2 text-xs font-medium text-link"
				}
			>
				Read article
				<ArrowRight
					aria-hidden
					className={"size-3.5 transition-transform group-hover:translate-x-0.5"}
				/>
			</span>
		</Link>
	);
}

function FeaturedCardLines() {
	return (
		<svg
			aria-hidden
			className={"pointer-events-none absolute inset-0 size-full"}
			viewBox={"0 0 320 180"}
			preserveAspectRatio={"none"}
			fill={"none"}
		>
			<line
				className={"stroke-fold-upper opacity-20"}
				x1={0}
				y1={28}
				x2={184}
				y2={90}
				strokeWidth={1.5}
				strokeDasharray={"6 6"}
				vectorEffect={"non-scaling-stroke"}
			/>
			<line
				className={"stroke-fold-lower opacity-25"}
				x1={0}
				y1={152}
				x2={184}
				y2={90}
				strokeWidth={1.5}
				strokeDasharray={"6 6"}
				vectorEffect={"non-scaling-stroke"}
			/>
			<line
				className={"stroke-fold-output opacity-25"}
				x1={184}
				y1={90}
				x2={320}
				y2={90}
				strokeWidth={2}
				vectorEffect={"non-scaling-stroke"}
			/>
		</svg>
	);
}
