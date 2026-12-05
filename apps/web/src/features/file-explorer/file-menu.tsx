import { useEffect, useRef } from "react";
import type { PropsWithChildren } from "react";

type Props = {
	label: string;
	onClose: () => void;
};

/**
 * The file tree's action menu. It takes focus when it opens, moves between items with the
 * arrow keys, and closes on Escape, which returns focus to the tree row.
 */
export function FileMenu(props: PropsWithChildren<Props>) {
	const { label, onClose, children } = props;

	const menuRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
	}, []);

	useEffect(() => {
		const menu = menuRef.current;
		const items = () => [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];

		// A native listener, because the tree stops keyboard events before React sees them.
		const handleKeyDown = (event: KeyboardEvent) => {
			const all = items();
			const index = all.findIndex((item) => item === document.activeElement);
			const targets: Record<string, number> = {
				ArrowDown: index + 1,
				ArrowUp: index - 1,
				Home: 0,
				End: -1,
			};
			const target = targets[event.key];

			if (target !== undefined) {
				all.at(target % all.length)?.focus();
			} else if (event.key === "Escape") {
				onClose();
			} else {
				return;
			}

			event.preventDefault();
			event.stopPropagation();
		};
		menu?.addEventListener("keydown", handleKeyDown);
		return () => menu?.removeEventListener("keydown", handleKeyDown);
	}, [onClose]);

	return (
		<div
			ref={menuRef}
			aria-label={label}
			className={
				"relative top-4 z-20 flex min-w-36 -translate-x-full flex-col rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
			}
			role={"menu"}
		>
			{children}
		</div>
	);
}

type ItemProps = {
	isDestructive?: boolean;
	onSelect: () => void;
};

export function FileMenuItem(props: PropsWithChildren<ItemProps>) {
	const { isDestructive = false, onSelect, children } = props;

	return (
		<button
			data-destructive={isDestructive}
			className={
				"flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground data-[destructive=true]:text-destructive data-[destructive=true]:hover:text-destructive"
			}
			role={"menuitem"}
			type={"button"}
			onClick={onSelect}
		>
			{children}
		</button>
	);
}
