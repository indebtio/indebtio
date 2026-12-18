/** The one part of Node's types this app needs; workerd provides it through nodejs_compat. */
declare module "node:async_hooks" {
	export class AsyncLocalStorage<T> {
		run<R>(store: T, callback: () => R): R;
		getStore(): T | undefined;
	}
}
