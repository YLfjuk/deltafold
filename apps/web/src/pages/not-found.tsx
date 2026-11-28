import { HomeLayout } from "fumadocs-ui/layouts/home";
import { DefaultNotFound } from "fumadocs-ui/layouts/home/not-found";

import { baseOptions } from "@/layouts/base";

export function NotFound() {
	return (
		<HomeLayout {...baseOptions()}>
			<DefaultNotFound />
		</HomeLayout>
	);
}
