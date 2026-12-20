/** Every page of the site. A new .astro page is included by itself. */
import type { APIRoute } from "astro";

const pages = Object.keys(import.meta.glob("./**/*.astro"))
	.map((file) => file.replace(/^\./, "").replace(/(index)?\.astro$/, ""))
	.filter((path) => path !== "/404")
	.map((path) => (path.endsWith("/") ? path : `${path}/`))
	.sort();

export const GET: APIRoute = ({ site }) =>
	new Response(
		`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map((path) => `\t<url><loc>${new URL(path, site)}</loc></url>`).join("\n")}
</urlset>
`,
		{ headers: { "Content-Type": "application/xml" } },
	);
