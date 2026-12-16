// Passkey sign-in, sign-up and "add a passkey" for Indebtio's sign-in pages.
// Uses the browser's built-in WebAuthn JSON helpers, so no library is needed.
(() => {
	const errorBox = document.querySelector("[data-error]");

	function showError(message) {
		if (!errorBox) return alert(message);
		errorBox.textContent = message;
		errorBox.hidden = false;
	}

	function supported() {
		return (
			window.PublicKeyCredential &&
			typeof PublicKeyCredential.parseCreationOptionsFromJSON === "function" &&
			typeof PublicKeyCredential.parseRequestOptionsFromJSON === "function"
		);
	}

	async function post(url, body) {
		const response = await fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
			credentials: "same-origin",
		});
		const data = await response.json().catch(() => ({}));
		if (!response.ok) throw new Error(data.error || "Something went wrong. Try again.");
		return data;
	}

	async function register(prefix, body) {
		const options = await post(`${prefix}/options`, body);
		const credential = await navigator.credentials.create({
			publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
		});
		return post(`${prefix}/verify`, credential.toJSON());
	}

	function showRecoveryCodes(codes, next) {
		const main = document.querySelector("main");
		main.replaceChildren();
		const h1 = document.createElement("h1");
		h1.textContent = "Welcome to Indebtio";
		const p = document.createElement("p");
		p.className = "lede";
		p.textContent =
			"Save these recovery codes somewhere safe, like a password manager. Each one signs you in once if you lose your passkey. They won't be shown again.";
		const list = document.createElement("ol");
		list.className = "codes";
		for (const code of codes) {
			const li = document.createElement("li");
			li.textContent = code;
			list.append(li);
		}
		const link = document.createElement("a");
		link.className = "button primary wide";
		link.href = next;
		link.textContent = "I've saved them, continue";
		main.append(h1, p, list, link);
	}

	function run(task) {
		return async (event) => {
			event.preventDefault();
			if (!supported()) {
				showError(
					"This browser doesn't support passkeys. Update it, or sign in with a recovery code.",
				);
				return;
			}
			const button = event.submitter || event.currentTarget;
			if (button.getAttribute?.("aria-busy") === "true") return;
			button.setAttribute?.("aria-busy", "true");
			if (errorBox) errorBox.hidden = true;
			try {
				await task(event);
			} catch (error) {
				// NotAllowedError = the user cancelled the passkey prompt.
				if (!(error && error.name === "NotAllowedError")) showError(error.message || String(error));
			} finally {
				button.removeAttribute?.("aria-busy");
			}
		};
	}

	const login = document.querySelector("[data-passkey-login]");
	login?.addEventListener(
		"click",
		run(async () => {
			const options = await post("/auth/passkey/login/options", { next: login.dataset.next });
			const credential = await navigator.credentials.get({
				publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
			});
			const { next } = await post("/auth/passkey/login/verify", credential.toJSON());
			location.assign(next);
		}),
	);

	const signup = document.querySelector("[data-passkey-register]");
	signup?.addEventListener(
		"submit",
		run(async () => {
			const displayName = new FormData(signup).get("displayName");
			const { codes, next } = await register("/auth/passkey/register", {
				displayName,
				next: signup.dataset.next,
			});
			showRecoveryCodes(codes, next);
		}),
	);

	const add = document.querySelector("[data-passkey-add]");
	add?.addEventListener(
		"click",
		run(async () => {
			const { next } = await register("/auth/passkey/add", {});
			location.assign(next);
		}),
	);
})();
