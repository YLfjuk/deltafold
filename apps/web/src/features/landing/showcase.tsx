import { HingeMark } from "@/design/hinge-mark";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/design/ui/tabs";
import type { HighlightedExample, HighlightedPanel } from "./highlight";
import { Section } from "./section";

type Props = {
	examples: ReadonlyArray<HighlightedExample>;
};

/** One history in, three results out: an upgrade plan, a release plan, and a changelog. */
export function Showcase(props: Props) {
	const { examples } = props;

	const [first] = examples;
	if (first === undefined) return null;

	return (
		<Tabs className={"gap-0"} defaultValue={first.id}>
			<Section
				title={"What one history produces"}
				aside={
					<TabsList aria-label={"Examples"}>
						{examples.map((example) => (
							<TabsTrigger key={example.id} value={example.id}>
								{example.label}
							</TabsTrigger>
						))}
					</TabsList>
				}
			>
				{examples.map((example) => (
					<TabsContent key={example.id} value={example.id}>
						<div className={"flex flex-col gap-2 lg:flex-row lg:items-stretch"}>
							<CodePanel tone={"input"} panel={example.input} />
							<div aria-hidden className={"flex items-center justify-center"}>
								<div
									className={
										"flex size-8 rotate-90 items-center justify-center rounded-lg border border-border-strong bg-card lg:rotate-0"
									}
								>
									<HingeMark className={"size-4"} />
								</div>
							</div>
							<CodePanel tone={"output"} panel={example.output} />
						</div>
					</TabsContent>
				))}
			</Section>
		</Tabs>
	);
}

type CodePanelProps = {
	tone: "input" | "output";
	panel: HighlightedPanel;
};

function CodePanel(props: CodePanelProps) {
	const { tone, panel } = props;

	return (
		<figure
			data-slot={"code-panel"}
			className={
				"flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-code-border bg-code text-code-foreground"
			}
		>
			<figcaption
				className={
					"flex items-center justify-between gap-2 border-b border-code-border bg-code-bar px-3 py-2 font-mono text-xs text-code-muted"
				}
			>
				<span className={"truncate"}>{panel.title}</span>
				{tone === "input" ? (
					<span
						className={
							"shrink-0 rounded-full bg-fold-upper/20 px-2 py-0.5 text-xs font-semibold text-fold-upper"
						}
					>
						{panel.badge}
					</span>
				) : (
					<span
						className={
							"shrink-0 rounded-full bg-fold-output/20 px-2 py-0.5 text-xs font-semibold text-fold-output"
						}
					>
						{panel.badge}
					</span>
				)}
			</figcaption>
			{/* Shiki output, highlighted on the server from the strings in examples.ts. */}
			<div dangerouslySetInnerHTML={{ __html: panel.html }} />
		</figure>
	);
}
