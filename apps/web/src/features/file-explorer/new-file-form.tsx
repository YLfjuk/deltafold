import { X } from "lucide-react";

import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";

import { Button } from "@/design/button";

/** The outcome of creating a file: its workspace path, or why it was rejected. */
export type CreateResult =
	| { readonly isCreated: true; readonly path: string }
	| { readonly isCreated: false; readonly error: string };

type Props = {
	/** Prefills the path, such as a folder the file goes in. */
	initialPath: string;
	onCreate: (path: string) => Promise<CreateResult>;
	onCreated: (path: string) => void;
	onClose: () => void;
};

/** Asks for a new file's path. It stays open with the error when creating fails. */
export function NewFileForm(props: Props) {
	const { initialPath, onCreate, onCreated, onClose } = props;

	const [path, setPath] = useState(initialPath);
	const [error, setError] = useState<string>();
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		// Wait a frame, so a closing file menu does not take focus back to its row.
		const frame = requestAnimationFrame(() => {
			const input = inputRef.current;

			if (input === null) return;

			input.focus();
			input.setSelectionRange(input.value.length, input.value.length);
		});
		return () => cancelAnimationFrame(frame);
	}, []);

	function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		void onCreate(path).then((result) => {
			if (result.isCreated) onCreated(result.path);
			else setError(result.error);
		});
	}

	function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
		if (event.key === "Escape") onClose();
	}

	return (
		<form className={"flex flex-col gap-1 border-b bg-card px-3 pb-2"} onSubmit={handleSubmit}>
			<div className={"flex items-center gap-1"}>
				<input
					ref={inputRef}
					aria-label={"New file path"}
					className={
						"h-7 min-w-0 flex-1 rounded-sm border bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
					}
					placeholder={"path/to/file.ts"}
					type={"text"}
					value={path}
					onChange={(event) => {
						setPath(event.target.value);
						setError(undefined);
					}}
					onKeyDown={handleKeyDown}
				/>
				<Button
					aria-label={"Cancel new file"}
					size={"icon-sm"}
					title={"Cancel"}
					type={"button"}
					variant={"ghost"}
					onClick={onClose}
				>
					<X aria-hidden className={"size-3.5"} />
				</Button>
			</div>
			{error !== undefined ? <p className={"text-xs text-destructive"}>{error}</p> : null}
		</form>
	);
}
