import { useFormatForDisplay } from "@tanstack/react-hotkeys";

import { Kbd, KbdGroup } from "@/ui/components/kbd";
import type { Shortcut } from "./sections";

type Props = {
	hotkey: Shortcut["hotkeys"][number];
};

/** A hotkey as key chips. A sequence shows each step. */
export function HotkeyKbd(props: Props) {
	const { hotkey } = props;

	const formatForDisplay = useFormatForDisplay();
	const steps = typeof hotkey === "string" ? [hotkey] : hotkey;

	return (
		<KbdGroup>
			{steps.flatMap((step) =>
				formatForDisplay(step, { parts: true }).map((part) => (
					<Kbd key={`${step}-${part}`}>{part}</Kbd>
				)),
			)}
		</KbdGroup>
	);
}
