import { cn } from "cn";

import type { ComponentProps } from "react";

import { TabsList as BaseTabsList, TabsTrigger as BaseTabsTrigger } from "@/ui/components/tabs";

export { Tabs, TabsContent } from "@/ui/components/tabs";

export function TabsList({ className, ...rest }: ComponentProps<typeof BaseTabsList>) {
	return (
		<BaseTabsList className={cn("h-auto gap-0.5 border bg-card p-0.75", className)} {...rest} />
	);
}

export function TabsTrigger({ className, ...rest }: ComponentProps<typeof BaseTabsTrigger>) {
	return (
		<BaseTabsTrigger
			className={cn(
				"px-2.5 text-xs font-semibold text-muted-foreground data-[state=active]:bg-secondary data-[state=active]:shadow-none data-[state=active]:ring-1 data-[state=active]:ring-border-strong dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-secondary [&_svg:not([class*='size-'])]:size-3.5",
				className,
			)}
			{...rest}
		/>
	);
}
