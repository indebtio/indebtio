/**
 * A line in the Worker's logs for each change to who can get into an account,
 * so a break-in can be traced. Only ids: no names, codes, keys or addresses.
 */
export type SecurityEvent =
	| "account_created"
	| "account_deleted"
	| "signed_in"
	| "sign_in_failed"
	| "signed_out_everywhere"
	| "passkey_added"
	| "passkey_removed"
	| "recovery_codes_made"
	| "google_connected"
	| "google_removed"
	| "api_key_made"
	| "api_key_removed"
	| "pay_details_changed"
	| "calendar_made"
	| "calendar_removed"
	| "assistant_connected"
	| "assistant_removed"
	| "registration_refused"
	| "access_limited"
	| "debt_code_locked";

export function logSecurity(event: SecurityEvent, details: Record<string, string> = {}): void {
	console.log(JSON.stringify({ security: event, ...details }));
}
