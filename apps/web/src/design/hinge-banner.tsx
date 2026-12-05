/**
 * Background layers from `notes/assets/banner.svg` (glow, diagonal crease, and hinge
 * construction lines, without the wordmark or mark), split across three parallax planes
 * that follow `--parallax-x` and `--parallax-y` on an ancestor. All three converging rays
 * stay in one layer so their junction at (540, 180) never separates.
 */
export function HingeBannerBackground() {
	return (
		<>
			<div
				aria-hidden
				className={"parallax-far pointer-events-none absolute -inset-8 bg-hero-glow"}
			/>
			<div aria-hidden className={"parallax-mid pointer-events-none absolute -inset-8"}>
				<svg
					className={"size-full"}
					viewBox={"0 0 1280 360"}
					preserveAspectRatio={"none"}
					fill={"none"}
				>
					<line
						className={"stroke-current opacity-5 dark:opacity-10"}
						x1={610}
						y1={0}
						x2={450}
						y2={360}
						strokeWidth={1.5}
						vectorEffect={"non-scaling-stroke"}
					/>
				</svg>
			</div>
			<div aria-hidden className={"parallax-near pointer-events-none absolute -inset-8"}>
				<svg
					className={"size-full"}
					viewBox={"0 0 1280 360"}
					preserveAspectRatio={"none"}
					fill={"none"}
				>
					<line
						className={"stroke-fold-upper opacity-15 dark:opacity-20"}
						x1={0}
						y1={72}
						x2={540}
						y2={180}
						strokeWidth={2}
						strokeDasharray={"8 8"}
						vectorEffect={"non-scaling-stroke"}
					/>
					<line
						className={"stroke-fold-lower opacity-20 dark:opacity-25"}
						x1={0}
						y1={288}
						x2={540}
						y2={180}
						strokeWidth={2}
						strokeDasharray={"8 8"}
						vectorEffect={"non-scaling-stroke"}
					/>
					<line
						className={"stroke-fold-output opacity-15 dark:opacity-20"}
						x1={540}
						y1={180}
						x2={1280}
						y2={180}
						strokeWidth={2.5}
						vectorEffect={"non-scaling-stroke"}
					/>
				</svg>
			</div>
		</>
	);
}
