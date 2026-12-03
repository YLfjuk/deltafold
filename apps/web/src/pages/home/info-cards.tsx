/** What the docs offer people and agents. */
export function InfoCards() {
	return (
		<section>
			<div className={"mx-auto grid max-w-6xl gap-3 px-4 py-12 sm:px-6 md:grid-cols-2"}>
				<div className={"rounded-lg border bg-card p-4"}>
					<h2 className={"mb-2 flex items-center gap-2 text-sm font-bold"}>
						<span
							aria-hidden
							className={"h-3.5 w-1 shrink-0 rounded-sm bg-fold-upper"}
						/>
						Versioned docs
					</h2>
					<p className={"text-sm text-muted-foreground"}>
						Each package keeps live <code className={"text-foreground"}>next</code> docs
						beside frozen snapshots of selected releases under{" "}
						<code className={"text-foreground"}>
							/docs/packages/&lt;pkg&gt;/versions/&lt;v&gt;
						</code>
						. Pages on <code className={"text-foreground"}>next</code> link to the same
						page in the latest release, or to its overview when the page is new.
					</p>
				</div>
				<div className={"rounded-lg border bg-card p-4"}>
					<h2 className={"mb-2 flex items-center gap-2 text-sm font-bold"}>
						<span
							aria-hidden
							className={"h-3.5 w-1 shrink-0 rounded-sm bg-fold-lower"}
						/>
						Docs for agents
					</h2>
					<p className={"text-sm text-muted-foreground"}>
						<code className={"text-foreground"}>/llms.txt</code> lists every page and{" "}
						<code className={"text-foreground"}>/llms-full.txt</code> holds them all in
						one file. Each docs page also has a Markdown copy under{" "}
						<code className={"text-foreground"}>/llms.mdx/docs/</code>.
					</p>
				</div>
			</div>
		</section>
	);
}
