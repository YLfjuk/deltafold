import { useFormatForAria, useFormatForDisplay, useHotkey } from "@tanstack/react-hotkeys";
import type { Hotkey, HotkeyCallback, UseHotkeyChordOptions } from "@tanstack/react-hotkeys";

type Options = UseHotkeyChordOptions & { meta: { name: string } };

export type DisplayedHotkey = {
	readonly label: string;
	readonly keys: string;
	readonly ariaKeyShortcuts: string | undefined;
};

export function useDisplayedHotkey(
	hotkey: Hotkey,
	callback: HotkeyCallback,
	options: Options,
): DisplayedHotkey {
	const formatForDisplay = useFormatForDisplay();
	const formatForAria = useFormatForAria();

	useHotkey(hotkey, callback, options);

	const keys = formatForDisplay(hotkey);

	return {
		label: `${options.meta.name} (${keys})`,
		keys,
		ariaKeyShortcuts: formatForAria(hotkey),
	};
}
