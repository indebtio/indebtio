import { AsyncLocalStorage } from "node:async_hooks";

type Action = "signup" | "debt_recorded";
type Counter = { record(action: Action, count: number): Promise<unknown> };
// Requests from the assistant and the REST API share the debt transaction.
// Keep the opt-out decision scoped to the incoming request across async calls.
const counts = new AsyncLocalStorage<(action: Action, count: number) => void>();

export function withCounts<T>(
	request: Request,
	binding: unknown,
	ctx: Pick<ExecutionContext, "waitUntil">,
	run: () => T,
): T {
	if (
		!binding ||
		new URL(request.url).origin !== "https://indebt.io" ||
		request.headers.get("DNT") === "1" ||
		request.headers.get("Sec-GPC") === "1"
	)
		return run();
	return counts.run((action, count) => {
		ctx.waitUntil(
			Promise.resolve()
				.then(() => (binding as Counter).record(action, count))
				.catch(() => undefined),
		);
	}, run);
}

export function countAction(action: Action, count = 1) {
	if (count > 0) counts.getStore()?.(action, count);
}
