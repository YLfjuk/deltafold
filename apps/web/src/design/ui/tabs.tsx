import { cn } from "cn";
import { Tabs as TabsPrimitive } from "radix-ui";

import type { ComponentProps } from "react";

export function Tabs(props: ComponentProps<typeof TabsPrimitive.Root>) {
	const { className, ...rest } = props;

	return (
		<TabsPrimitive.Root
			data-slot={"tabs"}
			className={cn("flex flex-col gap-3", className)}
			{...rest}
		/>
	);
}

export function TabsList(props: ComponentProps<typeof TabsPrimitive.List>) {
	const { className, ...rest } = props;

	return (
		<TabsPrimitive.List
			data-slot={"tabs-list"}
			className={cn(
				"inline-flex w-fit items-center gap-0.5 rounded-lg border bg-card p-0.75 text-muted-foreground",
				className,
			)}
			{...rest}
		/>
	);
}

export function TabsTrigger(props: ComponentProps<typeof TabsPrimitive.Trigger>) {
	const { className, ...rest } = props;

	return (
		<TabsPrimitive.Trigger
			data-slot={"tabs-trigger"}
			className={cn(
				"inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-secondary data-[state=active]:text-foreground data-[state=active]:ring-1 data-[state=active]:ring-border-strong [&_svg]:size-3.5 [&_svg]:shrink-0",
				className,
			)}
			{...rest}
		/>
	);
}

export function TabsContent(props: ComponentProps<typeof TabsPrimitive.Content>) {
	const { className, ...rest } = props;

	return (
		<TabsPrimitive.Content
			data-slot={"tabs-content"}
			className={cn("outline-none", className)}
			{...rest}
		/>
	);
}
