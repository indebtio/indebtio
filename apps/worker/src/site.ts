/** Where this copy of Indebtio lives and who answers for it (cloudflare.config.ts). */
import { env } from "cloudflare:workers";

/** The app's address without https://, the way people say it: indebt.io. */
export const HOST: string = new URL(env.PUBLIC_URL).host;
/** The landing page, with the setup steps, docs, privacy policy and terms. */
export const SITE_URL: string = env.SITE_URL;
export const SUPPORT_EMAIL: string = env.SUPPORT_EMAIL;
