import { Link } from "@tanstack/react-router";
import { Maximize2 } from "lucide-react";

import { Section } from "./section";

type TreeRow = {
	readonly path: string;
	readonly status?: "added" | "modified" | "deleted";
};

// The starter project after `sh migrate.sh`, as the playground shows it.
const tree: ReadonlyArray<TreeRow> = [
	{ path: "app.json", status: "modified" },
	{ path: "legacy.config.json", status: "deleted" },
	{ path: "migrate.sh" },
	{ path: "package.json", status: "modified" },
	{ path: "widgets.config.json", status: "added" },
];

const selectedPath = "app.json";

/** A still picture of the playground that links to the real one. */
export function PlaygroundPreview() {
	return (
		<Section
			title={"Browser playground"}
			aside={
				<span className={"text-sm text-subtle-foreground"}>Runs in your browser tab</span>
			}
		>
			<div
				className={
					"overflow-hidden rounded-xl border border-border-strong bg-code font-mono text-xs text-code-foreground"
				}
			>
				<div
					className={
						"flex items-center justify-between gap-3 border-b border-code-border bg-code-bar px-3 py-2"
					}
				>
					<div className={"flex items-center gap-1.5"}>
						<span className={"size-2 rounded-full bg-code-muted opacity-40"} />
						<span className={"size-2 rounded-full bg-code-muted opacity-40"} />
						<span className={"size-2 rounded-full bg-code-muted opacity-40"} />
						<span className={"ms-2 font-sans text-sm font-semibold"}>
							Scripted upgrade
						</span>
					</div>
					<Link
						aria-label={"Open the playground"}
						className={
							"inline-flex size-7 items-center justify-center rounded-md border border-code-border text-code-muted transition-colors hover:text-code-foreground"
						}
						title={"Open the playground"}
						to={"/playground"}
					>
						<Maximize2 aria-hidden className={"size-3.5"} />
					</Link>
				</div>
				<div className={"flex flex-col sm:flex-row"}>
					<ul
						className={
							"flex shrink-0 flex-col gap-0.5 border-b border-code-border p-3 text-code-muted sm:w-56 sm:border-e sm:border-b-0"
						}
					>
						{tree.map((row) => (
							<li
								key={row.path}
								className={
									row.path === selectedPath
										? "flex justify-between gap-2 rounded-sm bg-fold-lower/20 px-1.5 py-0.5 text-code-foreground"
										: "flex justify-between gap-2 px-1.5 py-0.5"
								}
							>
								<span className={"truncate"}>{row.path}</span>
								<StatusLetter status={row.status} />
							</li>
						))}
					</ul>
					<div className={"flex min-w-0 flex-1 flex-col"}>
						<pre
							className={
								"overflow-x-auto border-b border-code-border p-3 leading-relaxed"
							}
						>
							<span className={"text-syntax-comment"}>{`// ${selectedPath}`}</span>
							{"\n{\n"}
							<span className={"block bg-diff-deleted text-diff-deleted-foreground"}>
								- "timeout": 30,
							</span>
							<span className={"block bg-diff-added text-diff-added-foreground"}>
								+ "requestTimeout": 30,
							</span>
							{'   "retries": 3\n}'}
						</pre>
						<pre
							className={
								"overflow-x-auto bg-terminal p-3 leading-relaxed text-terminal-foreground"
							}
						>
							<Prompt />
							{"sh migrate.sh\n"}
							{"Upgrade @acme/widgets from 1.0.0 to 2.0.0? (y/N) y\n"}
							{"Upgraded @acme/widgets to 2.0.0.\n"}
							<Prompt />
							<span
								aria-hidden
								className={"inline-block h-3.5 w-2 translate-y-0.5 bg-status-added"}
							/>
						</pre>
					</div>
				</div>
			</div>
		</Section>
	);
}

const Prompt = () => (
	<>
		<span className={"text-diff-added-foreground"}>~/workspace</span>
		<span className={"text-fold-upper"}> $ </span>
	</>
);

type StatusLetterProps = {
	status: TreeRow["status"];
};

function StatusLetter(props: StatusLetterProps) {
	const { status } = props;

	if (status === "added") return <span className={"font-bold text-status-added"}>A</span>;

	if (status === "modified") return <span className={"font-bold text-status-modified"}>M</span>;

	if (status === "deleted") return <span className={"font-bold text-status-deleted"}>D</span>;

	return null;
}
