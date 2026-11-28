import { Check, Copy } from "lucide-react";

import { useState } from "react";

import { Button } from "@/design/ui/button";

type Props = {
	command: string;
};

/** A shell command with a button that copies it. */
export function CopyCommand(props: Props) {
	const { command } = props;

	const [isCopied, setIsCopied] = useState(false);

	function handleCopy() {
		void navigator.clipboard.writeText(command).then(() => {
			setIsCopied(true);
			setTimeout(() => setIsCopied(false), 1500);
		});
	}

	return (
		<div
			className={
				"inline-flex h-9 items-center gap-2 rounded-md border bg-card ps-3 pe-1 font-mono text-sm text-muted-foreground"
			}
		>
			<span>
				<span aria-hidden className={"text-fold-upper"}>
					${" "}
				</span>
				{command}
			</span>
			<Button
				aria-label={isCopied ? "Copied" : "Copy install command"}
				size={"icon-sm"}
				title={isCopied ? "Copied" : "Copy command"}
				type={"button"}
				variant={"ghost"}
				onClick={handleCopy}
			>
				{isCopied ? (
					<Check aria-hidden className={"size-3.5 text-status-added"} />
				) : (
					<Copy aria-hidden className={"size-3.5"} />
				)}
			</Button>
		</div>
	);
}
