import { createFileRoute } from "@tanstack/react-router";

import { blogConfig } from "@/configs/blog";
import { blogPosts } from "@/lib/blog/server";

export const Route = createFileRoute("/blog/llms.txt")({
	server: {
		handlers: {
			GET: () =>
				new Response(
					[
						`# ${blogConfig.title}`,
						"",
						`> ${blogConfig.description}`,
						"",
						...blogPosts().map(
							(post) =>
								`- [${post.data.title}](${post.url}): ${post.data.description} (${post.data.date})`,
						),
						"",
					].join("\n"),
					{ headers: { "Content-Type": "text/plain; charset=utf-8" } },
				),
		},
	},
});
