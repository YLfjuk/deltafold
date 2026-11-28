type Props = {
	label: string;
};

/** The Lap hinge mark beside the wordmark. Facet colors follow the active theme. */
export function Logo(props: Props) {
	const { label } = props;

	return (
		<span className={"inline-flex items-center gap-2 font-semibold tracking-tight"}>
			<svg aria-hidden className={"size-6"} viewBox={"0 0 64 64"} fill={"none"}>
				<path
					className={"fill-fold-upper"}
					d={
						"M12.5 9C9.6 9 7.5 11.4 7.5 14.3C7.5 16.1 8.4 17.8 9.9 18.8L27.5 34.5L37.5 24.5L15.8 9.8C14.8 9.2 13.7 9 12.5 9Z"
					}
				/>
				<path
					className={"fill-fold-lower"}
					d={
						"M12.5 55C9.6 55 7.5 52.6 7.5 49.7C7.5 47.9 8.4 46.2 9.9 45.2L20.5 35.8L28.2 43.5L15.8 54.2C14.8 54.8 13.7 55 12.5 55Z"
					}
				/>
				<path
					className={"fill-fold-output"}
					d={"M44.5 25H52C55.3 25 58 27.7 58 31V33C58 36.3 55.3 39 52 39H30.5L44.5 25Z"}
				/>
			</svg>
			{label}
		</span>
	);
}
