/** Splitting one bill the user paid: each other person gets a debt of their own. */
import type { User } from "../db/users.ts";
import type { Links } from "./access.ts";
import { createDebts } from "./debts.ts";
import { DomainError } from "./errors.ts";
import { formatMoney, isCurrency, toMinor, toDecimal } from "./money.ts";
import { normalizeName } from "./names.ts";

/** The most people on one bill, besides the user. */
export const MAX_PEOPLE = 10;

export interface SplitInput {
	total: string;
	currency?: string;
	/** Without an amount, a person shares what's left equally with the others who have none. */
	people: { name: string; amount?: string }[];
	/** Whether the user has an equal share too. Default true. */
	includeUser?: boolean;
	lentOn?: string;
	dueOn?: string;
	note?: string;
	requestId?: string;
	confirmDuplicate?: boolean;
}

/**
 * Each person's share in minor units, and the user's. An amount that doesn't
 * divide leaves a few cents: the user takes them, or the first people on the
 * list if the user has no share.
 */
export function shares(
	totalMinor: number,
	fixed: (number | null)[],
	includeUser: boolean,
): { people: number[]; user: number } | null {
	const rest = totalMinor - fixed.reduce<number>((sum, f) => sum + (f ?? 0), 0);
	const equal = fixed.filter((f) => f === null).length;
	if (rest < 0) return null;
	// Everyone has an amount: what's left is the user's own part.
	if (!equal) return rest && !includeUser ? null : { people: fixed as number[], user: rest };
	const ways = equal + (includeUser ? 1 : 0);
	const each = Math.floor(rest / ways);
	let spare = includeUser ? 0 : rest - each * ways;
	const people = fixed.map((f) => f ?? each + (spare-- > 0 ? 1 : 0));
	return { people, user: totalMinor - people.reduce((sum, p) => sum + p, 0) };
}

export async function splitBill(db: D1Database, user: User, input: SplitInput, links: Links) {
	const currency = (input.currency ?? user.home_currency ?? "").toUpperCase();
	if (!currency) {
		throw new DomainError("Which currency? The account has no home currency yet.");
	}
	if (!isCurrency(currency)) throw new DomainError(`${currency} isn't an ISO 4217 currency code.`);
	if (!input.people.length || input.people.length > MAX_PEOPLE) {
		throw new DomainError(`A bill can be split with 1 to ${MAX_PEOPLE} other people.`);
	}
	const names = input.people.map((p) => normalizeName(p.name));
	const twice = input.people.find((_, i) => names.indexOf(names[i]!) !== i);
	if (twice) {
		throw new DomainError(
			`${twice.name} is on the list twice. Give each person once, with a last name or initial if two share a name.`,
		);
	}
	const totalMinor = toMinor(input.total, currency);
	const includeUser = input.includeUser ?? true;
	const split = shares(
		totalMinor,
		input.people.map((p) => (p.amount === undefined ? null : toMinor(p.amount, currency))),
		includeUser,
	);
	if (!split) {
		throw new DomainError(
			`The amounts don't add up to the total of ${formatMoney(totalMinor, currency)}. Check them with the user.`,
		);
	}
	if (split.people.some((minor) => minor <= 0)) {
		throw new DomainError("Someone's share would be nothing. Check the amounts with the user.");
	}
	const created = await createDebts(
		db,
		user,
		input.people.map((person, i) => ({
			direction: "owed_to_me" as const,
			counterpartyName: person.name,
			amount: toDecimal(split.people[i]!, currency),
			currency,
			lentOn: input.lentOn,
			dueOn: input.dueOn,
			note: input.note,
			requestId: input.requestId && `${input.requestId}#${i}`,
			confirmDuplicate: input.confirmDuplicate,
		})),
		links,
	);
	return { created, currency, totalMinor, userMinor: split.user };
}
