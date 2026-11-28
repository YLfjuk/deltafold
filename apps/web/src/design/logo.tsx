import { HingeFacets } from "./hinge-mark";
import { wordmarkPaths } from "./wordmark-paths";

type Props = {
	label: string;
};

/** The Lap hinge mark beside the outlined `deltafold` wordmark. */
export function Logo(props: Props) {
	const { label } = props;

	return (
		<svg
			role={"img"}
			aria-label={label}
			className={"h-7 w-28"}
			viewBox={"0 0 256 64"}
			fill={"none"}
		>
			<HingeFacets />
			<path className={"fill-current opacity-90"} d={wordmarkPaths.delta} />
			<path className={"fill-current"} d={wordmarkPaths.fold} />
		</svg>
	);
}
