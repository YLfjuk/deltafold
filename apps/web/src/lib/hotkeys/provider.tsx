import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { useStore } from "@tanstack/react-store";

import { useEffect } from "react";
import type { PropsWithChildren } from "react";

import { hotkeyPreferences } from "./preferences";

/** Wraps the site once. Turning off single-key shortcuts suspends character keys everywhere. */
export function HotkeysRootProvider(props: PropsWithChildren) {
	const { children } = props;

	const singleKeyShortcuts = useStore(hotkeyPreferences, (state) => state.singleKeyShortcuts);

	useEffect(() => hotkeyPreferences.actions.load(), []);

	return <HotkeysProvider suspendCharacterKeys={!singleKeyShortcuts}>{children}</HotkeysProvider>;
}
