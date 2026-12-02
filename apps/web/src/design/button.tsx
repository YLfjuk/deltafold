import { cva } from "class-variance-authority";
import { cn } from "cn";

import type { ComponentProps } from "react";

import { Button as BaseButton } from "@/ui/components/button";

const brandVariants = cva("", {
	variants: {
		variant: {
			default: "font-semibold",
			destructive: "",
			outline:
				"border-border-strong bg-card text-foreground shadow-none dark:bg-card dark:hover:bg-accent",
			secondary: "",
			ghost: "text-muted-foreground",
			link: "",
		},
		size: {
			default: "",
			xs: "",
			sm: "",
			lg: "",
			icon: "",
			"icon-xs": "",
			"icon-sm": "size-7",
			"icon-lg": "",
		},
	},
});

/** The shadcn button with the site's weights, outline surface, and compact icon size. */
export function Button({
	className,
	variant = "default",
	size = "default",
	...rest
}: ComponentProps<typeof BaseButton>) {
	return (
		<BaseButton
			className={cn(brandVariants({ variant, size }), className)}
			size={size}
			variant={variant}
			{...rest}
		/>
	);
}
