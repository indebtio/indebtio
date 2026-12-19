// Passkey sign-in, sign-up and "add a passkey" for Indebtio's sign-in pages.
// Uses the browser's built-in WebAuthn JSON helpers, so no library is needed.
(() => {
	const errorBox = document.querySelector("[data-error]");
	const infoBox = document.querySelector("[data-info]");

	function showError(message) {
		if (!errorBox) return alert(message);
		errorBox.textContent = message;
		errorBox.hidden = false;
	}

	function showInfo(message) {
		if (!infoBox) return;
		infoBox.textContent = message;
		infoBox.hidden = !message;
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
		if (data.confirm) {
			// Sign in again first; the page comes back afterwards.
			location.assign(data.confirm);
			return new Promise(() => {});
		}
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

	// The same markup as RecoveryCodes in src/web/pages.tsx, built after sign-up.
	function showRecoveryCodes(codes, next) {
		const title = document.querySelector("[data-title]");
		const sheet = document.querySelector("[data-sheet]");
		const el = (tag, props = {}, text) => {
			const node = Object.assign(document.createElement(tag), props);
			if (text) node.textContent = text;
			return node;
		};
		const list = el("ol", { className: "codes" });
		list.dataset.codes = "";
		for (const code of codes) list.append(el("li", {}, code));
		const actions = el("div", { className: "actions split" });
		const copy = el("button", { type: "button", className: "secondary" }, "Copy codes");
		copy.dataset.codesCopy = "";
		const download = el("button", { type: "button", className: "secondary" }, "Download as text");
		download.dataset.codesDownload = "";
		actions.append(copy, download);
		const status = el("p", { className: "hint" });
		status.setAttribute("role", "status");
		status.dataset.codesStatus = "";
		const heading = el("h1", { tabIndex: -1 }, "Welcome to Indebtio");
		title.replaceChildren(
			heading,
			el(
				"p",
				{},
				"Save these recovery codes somewhere safe, like a password manager. Each one signs you in once if you lose your passkey. They won't be shown again.",
			),
		);
		sheet.replaceChildren(
			list,
			actions,
			status,
			el("a", { className: "button primary wide", href: next }, "I've saved them, continue"),
		);
		heading.focus();
	}

	// Copy and download for recovery codes, on the server-rendered page and after sign-up.
	document.addEventListener("click", async (event) => {
		const target = event.target instanceof Element ? event.target : null;
		const copy = target?.closest("[data-codes-copy]");
		const download = target?.closest("[data-codes-download]");
		if (!copy && !download) return;
		const codes = [...document.querySelectorAll("[data-codes] li")].map((li) => li.textContent);
		const text = `Indebtio recovery codes (each works once)\n\n${codes.join("\n")}\n`;
		const status = document.querySelector("[data-codes-status]");
		if (copy) {
			try {
				await navigator.clipboard.writeText(text);
				if (status) status.textContent = "Copied. Paste them into your password manager.";
			} catch {
				if (status) status.textContent = "Couldn't copy. Select the codes and copy them yourself.";
			}
		} else {
			const link = document.createElement("a");
			link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
			link.download = "indebtio-recovery-codes.txt";
			link.click();
			URL.revokeObjectURL(link.href);
			if (status) status.textContent = "Downloaded indebtio-recovery-codes.txt.";
		}
	});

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
			const label = button.textContent;
			button.setAttribute?.("aria-busy", "true");
			button.textContent = "Waiting for your passkey…";
			if (errorBox) errorBox.hidden = true;
			showInfo("");
			try {
				await task(event);
			} catch (error) {
				// NotAllowedError = the user cancelled the passkey prompt, or it timed out.
				if (error && error.name === "NotAllowedError") {
					showInfo("No passkey was used. Try again when you're ready.");
				} else {
					showError(error.message || String(error));
				}
			} finally {
				button.removeAttribute?.("aria-busy");
				button.textContent = label;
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
