/**
 * Finding a debt the way people talk about it: "Tom paid me 50", not by id.
 * One match is used; none or several is an error that lists the choices, so
 * the assistant can ask the user instead of guessing.
 */
import { formatMoney } from "./money.ts";
import { balanceMinor, getDebt, listDebts, type DebtWithBalance, type Direction } from "./debts.ts";
import { DomainError } from "./errors.ts";
import { normalizeName } from "./names.ts";

export interface DebtRef {
	debtId?: string;
	/** The other person's name, as the user says it. */
	person?: string;
	direction?: Direction;
}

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

function matches(debts: DebtWithBalance[], person: string): DebtWithBalance[] {
	const wanted = normalizeName(person);
	const exact = debts.filter((d) => normalizeName(d.counterparty_name) === wanted);
	if (exact.length) return exact;
	// "Tom" finds "Tom Walsh"; "Walsh" finds it too.
	return debts.filter((d) =>
		normalizeName(d.counterparty_name)
			.split(" ")
			.some((word) => word.startsWith(wanted) || wanted.split(" ").includes(word)),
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
	if (!found.length) {
		const names = [...new Set(open.map((d) => d.counterparty_name))];
		throw new DomainError(
			`There's no open debt with "${person}".` +
				(names.length
					? ` Open debts are with: ${names.join(", ")}. If one of these is who the user means, call again with that name; otherwise check with the user.`
					: " The user has no open debts."),
		);
	}
	throw new DomainError(
		`More than one debt matches "${person}":\n${found.map(describeDebt).join("\n")}\nAsk the user which one they mean, then call again with its debtId.`,
	);
}
