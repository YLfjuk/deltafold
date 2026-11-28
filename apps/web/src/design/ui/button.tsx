import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { Slot } from "radix-ui";

import type { ComponentProps } from "react";

export const buttonVariants = cva(
	"inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
	{
		variants: {
			variant: {
				default: "bg-primary font-semibold text-primary-foreground hover:bg-primary/90",
				outline:
					"border border-border-strong bg-card text-foreground hover:bg-accent hover:text-accent-foreground",
				ghost: "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
				link: "text-link underline-offset-4 hover:underline",
			},
			size: {
				default: "h-9 px-4",
				sm: "h-8 gap-1.5 px-3",
				icon: "size-9",
				"icon-sm": "size-7",
			},
		},
		defaultVariants: {
			variant: "default",
			size: "default",
		},
	},
);

type Props = ComponentProps<"button"> &
	VariantProps<typeof buttonVariants> & {
		/** Renders the single child element, such as a link, with the button's classes. */
		asChild?: boolean;
	};

export function Button(props: Props) {
	const { className, variant = "default", size = "default", asChild = false, ...rest } = props;

	const Component = asChild ? Slot.Root : "button";

	return (
		<Component
			data-slot={"button"}
			className={cn(buttonVariants({ variant, size, className }))}
			{...rest}
		/>
	);
}
