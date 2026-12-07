export function BlogHeaderLines() {
	return (
		<svg
			aria-hidden
			className={"pointer-events-none absolute inset-0 size-full"}
			viewBox={"0 0 960 260"}
			preserveAspectRatio={"none"}
			fill={"none"}
		>
			<g strokeWidth={2}>
				<line
					className={"stroke-fold-upper opacity-15 dark:opacity-20"}
					x1={0}
					y1={36}
					x2={640}
					y2={136}
					strokeDasharray={"8 8"}
					vectorEffect={"non-scaling-stroke"}
				/>
				<line
					className={"stroke-fold-lower opacity-20 dark:opacity-25"}
					x1={0}
					y1={236}
					x2={640}
					y2={136}
					strokeDasharray={"8 8"}
					vectorEffect={"non-scaling-stroke"}
				/>
				<line
					className={"stroke-fold-output opacity-20 dark:opacity-25"}
					x1={640}
					y1={136}
					x2={960}
					y2={136}
					strokeWidth={2.5}
					vectorEffect={"non-scaling-stroke"}
				/>
				<line
					className={"stroke-current opacity-5 dark:opacity-10"}
					x1={710}
					y1={0}
					x2={570}
					y2={260}
					strokeWidth={1.5}
					vectorEffect={"non-scaling-stroke"}
				/>
			</g>
		</svg>
	);
}

export function FacetRule() {
	return (
		<div aria-hidden className={"flex h-0.5 w-full overflow-hidden"}>
			<span className={"flex-1 bg-fold-upper"} />
			<span className={"flex-1 bg-fold-lower"} />
			<span className={"flex-1 bg-fold-output"} />
		</div>
	);
}
