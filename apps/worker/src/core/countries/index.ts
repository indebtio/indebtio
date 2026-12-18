/**
 * Country packs: what a country's law says about how long a debt can be
 * claimed. They only feed warnings and never block anything.
 *
 * To add one, copy dk.ts, cite the law, and leave `verified` false until a
 * lawyer or a second reviewer from that country has checked it.
 */
import { dk } from "./dk.ts";

export interface CountryPack {
	/** ISO 3166-1 alpha-2. */
	country: string;
	name: string;
	/** The general limitation period for a private loan, in years. Use the shortest that can apply. */
	limitationYears: number;
	/** Whether the period starts again when the person who owes acknowledges the debt. */
	acknowledgmentRestarts: boolean;
	/** Where the rule is written. */
	source: string;
	/** What the estimate leaves out, for the assistant to pass on. */
	caveat: string;
	/** Checked by a lawyer or a second reviewer from the country. */
	verified: boolean;
}

export const COUNTRY_PACKS: CountryPack[] = [dk];

export function countryPack(country: string | null): CountryPack | undefined {
	return COUNTRY_PACKS.find((pack) => pack.country === country);
}
