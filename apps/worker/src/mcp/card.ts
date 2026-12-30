/**
 * The card some tools show inside the chat (MCP Apps, `io.modelcontextprotocol/ui`).
 * One page for all of them: it draws whichever result it's given, and its buttons
 * call the same tools the assistant does. Chat apps without MCP Apps ignore it and
 * use the tool's text, so nothing may be only in the card.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import html from "./card.html?raw";

const CARD_URI = "ui://indebtio/card.html";
const MIME_TYPE = "text/html;profile=mcp-app";

/** For a tool's `_meta`: its result is shown in the card. */
export const SHOWS_CARD = { ui: { resourceUri: CARD_URI } };

export function registerCard(server: McpServer): void {
	server.registerResource(
		"Indebtio card",
		CARD_URI,
		{ title: "Indebtio card", mimeType: MIME_TYPE },
		() => ({
			contents: [
				{
					uri: CARD_URI,
					mimeType: MIME_TYPE,
					text: html,
					_meta: {
						ui: {
							// It loads nothing from anywhere: everything comes with the tool's result.
							csp: { connectDomains: [], resourceDomains: [] },
							permissions: { clipboardWrite: {} },
							prefersBorder: true,
						},
						// ChatGPT wants the app's own domain. Not in ui.domain, where Claude expects another format.
						"openai/widgetDomain": env.PUBLIC_URL,
					},
				},
			],
		}),
	);
}
