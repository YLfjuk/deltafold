import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { Schema } from "effect";
import { useFumadocsLoader } from "fumadocs-core/source/client";

import { siteConfig } from "@/configs/site";
import { docsContent, getPageImageUrl, versionNotice } from "@/lib/docs";
import { serveDocsFile, source } from "@/lib/docs/server";
import { seo, techArticleJsonLd } from "@/lib/seo";
import { Docs } from "@/pages/docs";

export const Route = createFileRoute("/docs/$")({
	server: {
		handlers: {
			// `<page>.md` and the `llms.txt` files of each docs version. Other paths render the page.
			GET: async ({ request, next }) =>
				(await serveDocsFile(new URL(request.url).pathname)) ?? next(),
		},
	},
	component: Page,
	loader: async ({ params }) => {
		const data = await serverLoader({ data: splitSlugs(params._splat) });
		await docsContent(data.file)?.preload();
		return data;
	},
	head: ({ loaderData }) =>
		loaderData
			? seo({
					title: `${loaderData.title} | ${siteConfig.name}`,
					description: loaderData.description ?? siteConfig.description,
					path: loaderData.url,
					image: { path: loaderData.imageUrl, alt: loaderData.title },
					markdownPath: loaderData.markdownUrl,
					type: "article",
					jsonLd: techArticleJsonLd({
						title: loaderData.title,
						description: loaderData.description ?? siteConfig.description,
						path: loaderData.url,
						image: loaderData.imageUrl,
					}),
				})
			: {},
});

// Server function input arrives serialized, so check it before the page lookup.
const Slugs = Schema.mutable(Schema.Array(Schema.String));

const serverLoader = createServerFn({ method: "GET" })
	.validator(Schema.toStandardSchemaV1(Slugs))
	.handler(async ({ data: slugs }) => {
		const page = source.getPage(slugs);

		if (!page) throw notFound();

		return {
			file: { collection: page.type, path: page.data.info.path },
			title: page.data.title,
			description: page.data.description,
			url: page.url,
			notice: versionNotice(
				source.getPages().map((entry) => entry.url),
				page.url,
			),
			markdownUrl: `/llms.mdx${page.url}`,
			imageUrl: getPageImageUrl(page).url,
			pageTree: await source.serializePageTree(source.getPageTree()),
		};
	});

function splitSlugs(splat: string | undefined): string[] {
	return splat?.split("/").filter((slug) => slug.length > 0) ?? [];
}

function Page() {
	const data = useFumadocsLoader(Route.useLoaderData());

	return <Docs {...data} />;
}
