import { cn } from "cn";

const variants = {
	latest: "bg-primary/10 text-primary ring-primary/30",
	deprecated: "bg-destructive/10 text-destructive ring-destructive/25",
} as const;

type Props = {
	variant: keyof typeof variants;
};

/** Marks a version in the version picker, such as the newest release. */
export function VersionBadge(props: Props) {
	const { variant } = props;

	return (
		<span
			className={cn(
				"inline-flex items-center rounded-full px-1.5 py-0.5 text-xs leading-none font-medium ring-1 ring-inset",
				variants[variant],
			)}
		>
			{variant}
		</span>
	);
}
