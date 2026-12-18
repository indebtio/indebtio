import type { CountryPack } from "./index.ts";

/**
 * Forældelsesloven (the Danish Limitation Act, LBK 1238 of 9 November 2015):
 * - § 3(1): the period is 3 years.
 * - § 2(1) and (2): it runs from when payment could first be demanded, or from
 *   the end of the time given to pay.
 * - § 15: it's interrupted when the debtor acknowledges the debt.
 * - § 5(1): 10 years for a debt instrument (gældsbrev), or when the debt's
 *   existence and size are acknowledged in writing. Left out on purpose: whether
 *   a confirmation on the debt page counts is for a lawyer to say, and a warning
 *   that comes too early does less harm than one that comes too late.
 */
export const dk: CountryPack = {
	country: "DK",
	name: "Denmark",
	limitationYears: 3,
	acknowledgmentRestarts: true,
	source: "Forældelsesloven §§ 2, 3 and 15 (https://danskelove.dk/forældelsesloven)",
	caveat:
		"A signed debt instrument (gældsbrev), a written acknowledgment or a court decision can give 10 years.",
	verified: false,
};
