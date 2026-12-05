import { Search, X } from "lucide-react";

import type { KeyboardEvent, Ref } from "react";

type Props = {
	ref: Ref<HTMLInputElement>;
	value: string;
	onChange: (value: string) => void;
	onClear: () => void;
};

export function FilterInput(props: Props) {
	const { value, onChange, onClear, ref } = props;

	function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
		if (event.key === "Escape" && value !== "") {
			event.preventDefault();
			onChange("");
		}
	}

	return (
		<div className={"relative flex items-center"}>
			<Search
				aria-hidden
				className={"pointer-events-none absolute left-2.5 size-3.5 text-subtle-foreground"}
			/>
			<input
				ref={ref}
				aria-label={"Filter files"}
				className={
					"h-8 w-full rounded-md border bg-background py-1 pr-7 pl-8 font-mono text-xs text-foreground placeholder:text-subtle-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
				}
				placeholder={"Filter files..."}
				type={"text"}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={handleKeyDown}
			/>
			{value !== "" ? (
				<button
					aria-label={"Clear filter"}
					className={
						"absolute right-1.5 flex size-5 items-center justify-center rounded-sm text-subtle-foreground transition-colors hover:bg-accent hover:text-foreground"
					}
					title={"Clear filter"}
					type={"button"}
					onClick={onClear}
				>
					<X aria-hidden className={"size-3.5"} />
				</button>
			) : null}
		</div>
	);
}
