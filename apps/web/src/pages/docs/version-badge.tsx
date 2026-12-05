import { cn } from "cn";

const variants = {
	latest: "bg-primary/10 text-primary ring-primary/30",
	deprecated: "bg-destructive/10 text-destructive ring-destructive/25",
} as const;

type Props = {
	variant: keyof typeof variants;
};

export function VersionBadge(props: Props) {
	const { variant } = props;

	return (
		<span
			className={cn(
				"inline-block rounded-full px-1.5 py-0.75 text-xs font-medium ring-1 ring-inset [text-box:trim-both_cap_alphabetic]",
				variants[variant],
			)}
		>
			{variant}
		</span>
	);
}
