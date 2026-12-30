/**
 * Finding a debt the way people talk about it: "Tom paid me 50", not by id.
 * One match is used; none or several is an error that lists the choices, so
 * the assistant can ask the user instead of guessing.
 */
import { formatMoney } from "./money.ts";
import {
	balanceMinor,
	getDebt,
	listDebts,
	OPEN_STATUSES,
	type DebtWithBalance,
	type Direction,
} from "./debts.ts";
import { DomainError } from "./errors.ts";
import { normalizeName } from "./names.ts";

export interface DebtRef {
	debtId?: string;
	/** The other person's name, as the user says it. */
	person?: string;
	direction?: Direction;
}

/** The most names listed when none matches. */
const MAX_NAMES = 50;

/** One line per debt, enough for the user to tell them apart. */
export function describeDebt(debt: DebtWithBalance): string {
	const who =
		debt.direction === "owed_to_me"
			? `${debt.counterparty_name} owes the user`
			: `the user owes ${debt.counterparty_name}`;
	const parts = [
		`${who} ${formatMoney(balanceMinor(debt), debt.currency)}`,
		debt.note && `"${debt.note}"`,
		`lent ${debt.lent_on}`,
		!["open", "disputed"].includes(debt.status) && debt.status.replace("_", " "),
	].filter(Boolean);
	return `- ${parts.join(", ")} (debtId ${debt.id})`;
}

export function matches(debts: DebtWithBalance[], person: string): DebtWithBalance[] {
	const wanted = normalizeName(person);
	const exact = debts.filter((d) => normalizeName(d.counterparty_name) === wanted);
	if (exact.length) return exact;
	// "Tom" and "Walsh" both find "Tom Walsh". Every word has to be in the name: with only
	// Tom Smith on file, a payment by "Tom Walsh" must not land on Tom Smith's debt.
	const words = wanted.split(" ");
	return debts.filter((d) => {
		const name = normalizeName(d.counterparty_name).split(" ");
		return words.every((word) => name.includes(word));
	});
}

/** Nobody by that name: says who there is, so a slip in a name is easy to put right. */
export function noMatch(person: string, debts: DebtWithBalance[]): DomainError {
	const open = debts.filter((d) => OPEN_STATUSES.includes(d.status));
	const names = [...new Set(open.map((d) => d.counterparty_name))];
	return new DomainError(
		`There's no open debt with "${person}".` +
			(names.length
				? ` Open debts are with: ${names.slice(0, MAX_NAMES).join(", ")}${names.length > MAX_NAMES ? ` and ${names.length - MAX_NAMES} more (see list_debts)` : ""}. If one of these is who the user means, call again with that name; otherwise check with the user.`
				: " The user has no open debts."),
	);
}

/**
 * Resolves a debt from its id or the other person's name. Open debts are
 * searched first; closed ones only when `includeClosed` is set and no open debt matches.
 */
export async function findDebt(
	db: D1Database,
	userId: string,
	ref: DebtRef,
	options: { includeClosed?: boolean } = {},
): Promise<DebtWithBalance> {
	if (ref.debtId) return getDebt(db, userId, ref.debtId);
	const person = ref.person?.trim();
	if (!person) {
		throw new DomainError("Say which debt: give debtId, or person with the other person's name.");
	}
	const open = await listDebts(db, userId, { status: "open", direction: ref.direction });
	let found = matches(open, person);
	if (!found.length && options.includeClosed) {
		const all = await listDebts(db, userId, { status: "closed", direction: ref.direction });
		found = matches(all, person);
	}
	if (found.length === 1) return found[0]!;
	if (!found.length) throw noMatch(person, open);
	throw new DomainError(
		`More than one debt matches "${person}":\n${found.map(describeDebt).join("\n")}\nAsk the user which one they mean, then call again with its debtId.`,
	);
}
