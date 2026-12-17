/**
 * A problem the person can fix: a bad amount, a debt that doesn't exist, a
 * payment larger than the balance. Its message is shown to them (through the
 * assistant or on the debt page), so it is plain and says what to do.
 */
export class DomainError extends Error {
	override name = "DomainError";
}

export function notFound(what = "debt"): DomainError {
	return new DomainError(`That ${what} doesn't exist, or isn't yours.`);
}
