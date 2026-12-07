import {
	backdropDataUri,
	logoDataUri,
	markDataUri,
	routeInputDataUri,
	routeOutputDataUri,
} from "./assets";

type OgBadgeTone = "package" | "released" | "next" | "api" | "indigo" | "orange" | "amber";

export type OgBadge = {
	readonly label: string;
	readonly tone: OgBadgeTone;
};

type OgVisual = "none" | "home" | "upgrade" | "playground" | "changelog";

type FacetTone = "upper" | "lower" | "output";

const dotToneByBadgeTone: Readonly<Partial<Record<OgBadgeTone, FacetTone>>> = {
	package: "upper",
	next: "upper",
	released: "output",
	api: "lower",
};

export type OgCardData = {
	readonly title: string;
	readonly titleAccent?: string;
	readonly description: string;
	readonly badges: ReadonlyArray<OgBadge>;
	readonly eyebrow?: {
		readonly primary: string;
		readonly secondary?: string;
	};
	readonly footerPath: string;
	readonly footerLabel: string;
	readonly footerTone: FacetTone;
	readonly visual?: OgVisual;
};

/** Static route OG card metadata declared via `staticData.og`; `footerPath` comes from the route. */
export type OgRouteCard = Omit<OgCardData, "footerPath">;

type Props = {
	readonly card: OgCardData;
};

function titleSize(title: string, hasAccent: boolean): "hero" | "lg" | "md" | "sm" {
	if (hasAccent) return "hero";

	if (title.length <= 26) return "lg";

	if (title.length <= 46) return "md";

	return "sm";
}

function clampText(text: string, maxLength: number): string {
	const normalized = text.trim().replace(/\s+/g, " ");

	if (normalized.length <= maxLength) return normalized;

	const slice = normalized.slice(0, maxLength - 1);
	const lastSpace = slice.lastIndexOf(" ");
	const boundary = lastSpace >= Math.ceil(slice.length / 2) ? slice.slice(0, lastSpace) : slice;

	return `${boundary.trimEnd()}…`;
}

export function OgCard(props: Props) {
	const { card } = props;
	const visual = card.visual ?? "none";
	const title = clampText(card.title, 76);
	const description = clampText(card.description, visual === "none" ? 190 : 145);
	const size = titleSize(
		card.titleAccent ? `${title} ${card.titleAccent}` : title,
		card.titleAccent !== undefined,
	);

	return (
		<div data-og={"root"}>
			<img alt={""} data-og={"backdrop"} height={630} src={backdropDataUri} width={1200} />
			<div data-og={"top-bar"}>
				<div data-og={"bar-upper"} />
				<div data-og={"bar-lower"} />
				<div data-og={"bar-output"} />
			</div>
			<div data-og={"frame"}>
				<div data-og={"header"}>
					<img alt={""} height={42} src={logoDataUri} width={168} />
					<div data-og={"badges"}>
						{card.badges.map((badge) => {
							const dotTone = dotToneByBadgeTone[badge.tone];

							return (
								<div
									key={`${badge.tone}-${badge.label}`}
									data-og={"badge"}
									data-tone={badge.tone}
								>
									{dotTone !== undefined ? (
										<div data-og={"dot"} data-tone={dotTone} />
									) : null}
									<span>{badge.label}</span>
								</div>
							);
						})}
					</div>
				</div>

				<div data-og={"body"}>
					{card.eyebrow ? (
						<div data-og={"eyebrow"}>
							<div data-og={"eyebrow-bar"} />
							<span>{card.eyebrow.primary}</span>
							{card.eyebrow.secondary ? (
								<span data-og={"eyebrow-muted"}>· {card.eyebrow.secondary}</span>
							) : null}
						</div>
					) : null}
					<h1 data-og={"title"} data-size={size}>
						<span>{title}</span>
						{card.titleAccent ? (
							<>
								<span>{"\u00A0"}</span>
								<span data-og={"title-accent"}>{card.titleAccent}</span>
							</>
						) : null}
					</h1>
					<p data-og={"description"}>{description}</p>
					<CardVisual visual={visual} />
				</div>

				<div data-og={"footer"}>
					<div data-og={"footer-left"}>
						<div data-og={"dot"} data-tone={card.footerTone} />
						<span>{clampText(card.footerPath, 62)}</span>
					</div>
					<div data-og={"footer-right"}>
						<img alt={""} height={24} src={markDataUri} width={24} />
						<span>{card.footerLabel}</span>
					</div>
				</div>
			</div>
		</div>
	);
}

type VisualProps = {
	readonly visual: OgVisual;
};

function CardVisual(props: VisualProps) {
	const { visual } = props;

	if (visual === "home") {
		return (
			<div data-og={"strip"}>
				<div data-og={"pillar"}>
					<div data-og={"pillar-bar"} />
					<div data-og={"pillar-copy"}>
						<span data-og={"pillar-title"}>Upgrade plans</span>
						<span data-og={"pillar-sub"}>Resolve routes & shortcuts</span>
					</div>
				</div>
				<div data-og={"pillar"}>
					<div data-og={"pillar-bar"} data-tone={"lower"} />
					<div data-og={"pillar-copy"}>
						<span data-og={"pillar-title"}>Releases</span>
						<span data-og={"pillar-sub"}>Bump version groups together</span>
					</div>
				</div>
				<div data-og={"pillar"}>
					<div data-og={"pillar-bar"} data-tone={"output"} />
					<div data-og={"pillar-copy"}>
						<span data-og={"pillar-title"}>Changelogs</span>
						<span data-og={"pillar-sub"}>Render notes from one history</span>
					</div>
				</div>
			</div>
		);
	}

	if (visual === "upgrade") {
		return (
			<div data-og={"route-strip"}>
				<div data-og={"version-chip"}>from 1.0.0</div>
				<img alt={""} height={12} src={routeInputDataUri} width={44} />
				<img alt={""} height={28} src={markDataUri} width={28} />
				<img alt={""} height={16} src={routeOutputDataUri} width={48} />
				<div data-og={"version-chip"} data-tone={"target"}>
					to 2.0.0
				</div>
				<span data-og={"route-label"}>Resolved upgrade guide & migration steps</span>
			</div>
		);
	}

	if (visual === "playground") {
		return (
			<div data-og={"terminal-strip"}>
				<div data-og={"term-row"}>
					<span data-og={"term-path"}>~/workspace</span>
					<span data-og={"term-prompt"}>$</span>
					<span data-og={"term-cmd"}>deltafold self plan --from 1.0.0 --to 2.0.0</span>
				</div>
				<div data-og={"term-row"}>
					<span data-og={"term-out"}>Route 1.0.0&gt;[1-to-2]&gt;2.0.0</span>
					<span data-og={"term-muted"}>·</span>
					<span data-og={"term-muted"}>inspect file diffs live in your browser</span>
				</div>
			</div>
		);
	}

	if (visual === "changelog") {
		return (
			<div data-og={"strip"}>
				<div data-og={"pillar"}>
					<div data-og={"pillar-bar"} />
					<div data-og={"pillar-copy"}>
						<span data-og={"pillar-title"}>Newest first</span>
						<span data-og={"pillar-sub"}>Published releases & notes</span>
					</div>
				</div>
				<div data-og={"pillar"}>
					<div data-og={"pillar-bar"} data-tone={"output"} />
					<div data-og={"pillar-copy"}>
						<span data-og={"pillar-title"}>Versioned snapshots</span>
						<span data-og={"pillar-sub"}>Linked to package docs</span>
					</div>
				</div>
			</div>
		);
	}

	return null;
}
