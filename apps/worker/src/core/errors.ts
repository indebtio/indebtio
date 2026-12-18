/**
 * A problem the person can fix: a bad amount, a debt that doesn't exist, a
 * payment larger than the balance. Its message is shown to them (through the
 * assistant or on the debt page), so it is plain and says what to do.
 */
export class DomainError extends Error {
	override name = "DomainError";
	/** Whether the thing asked for doesn't exist (a 404 in the REST API). */
	missing = false;
}

/** Too much in a short time (a 429 in the REST API). */
export class RateLimitError extends DomainError {}

export function notFound(what = "debt"): DomainError {
	const error = new DomainError(`That ${what} doesn't exist, or isn't yours.`);
	error.missing = true;
	return error;
}
