import { TanStackDevtools } from "@tanstack/react-devtools";
import { hotkeysDevtoolsPlugin } from "@tanstack/react-hotkeys-devtools";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";

export function Devtools() {
	if (!import.meta.env.DEV) return null;

	return (
		<TanStackDevtools
			config={{ hideUntilHover: true }}
			plugins={[
				{ name: "TanStack Router", render: <TanStackRouterDevtoolsPanel /> },
				hotkeysDevtoolsPlugin(),
			]}
		/>
	);
}
