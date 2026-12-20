/**
 * An earlier, unrelated version of this site had a blog about debt collection.
 * "Gone" makes search engines drop those pages sooner than a 404 does.
 */
import type { APIRoute } from "astro";

export const prerender = false;

export const ALL: APIRoute = () =>
	new Response(
		'<!doctype html><html lang="en"><meta charset="utf-8"><title>Gone · Indebtio</title><p>This page was removed. <a href="/">Go to Indebtio</a></p></html>',
		{
			status: 410,
			headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex" },
		},
	);
