import { HotkeyKbd } from "@/lib/hotkeys";
import type { Shortcut } from "@/lib/hotkeys";

type Props = {
	shortcut: Shortcut;
};

export function ShortcutRow(props: Props) {
	const { shortcut } = props;

	return (
		<li
			data-disabled={shortcut.isDisabled}
			className={
				"flex items-center justify-between gap-4 py-1.5 text-sm data-[disabled=true]:text-muted-foreground"
			}
		>
			<span className={"flex flex-col"}>
				{shortcut.name}
				{shortcut.description === undefined ? null : (
					<span className={"text-xs text-muted-foreground"}>{shortcut.description}</span>
				)}
			</span>
			<span className={"flex shrink-0 items-center gap-2"}>
				{shortcut.hotkeys.map((hotkey, index) => (
					<span
						key={typeof hotkey === "string" ? hotkey : hotkey.join(" ")}
						className={"flex items-center gap-2"}
					>
						{index === 0 ? null : (
							<span className={"text-xs text-muted-foreground"}>or</span>
						)}
						<HotkeyKbd hotkey={hotkey} />
					</span>
				))}
			</span>
		</li>
	);
}
