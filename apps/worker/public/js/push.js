// Turning push notifications on and off for this device (account page).
// The server keeps one subscription per browser; reminders and the other
// person's answers arrive as notifications.

const section = document.querySelector("[data-push]");

function fromBase64url(value) {
	const padded = value.replaceAll("-", "+").replaceAll("_", "/");
	const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function post(path, body) {
	const response = await fetch(path, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

if (section) {
	const status = section.querySelector("[data-push-status]");
	const on = section.querySelector("[data-push-on]");
	const off = section.querySelector("[data-push-off]");
	const iosHint = section.querySelector("[data-push-ios]");
	const say = (text) => {
		status.textContent = text;
		status.hidden = false;
	};
	const show = (subscribed) => {
		on.hidden = subscribed;
		off.hidden = !subscribed;
	};

	const supported =
		"serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
	const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
	const standalone =
		window.matchMedia("(display-mode: standalone)").matches || navigator.standalone;

	if (!supported) {
		on.hidden = true;
		if (ios && !standalone) iosHint.hidden = false;
		else
			say(
				"This browser can't show notifications. Due reminders still appear when you ask your assistant what's new.",
			);
	} else {
		navigator.serviceWorker
			.register("/sw.js")
			.then(async (registration) => {
				const existing = await registration.pushManager.getSubscription();
				show(Boolean(existing) && Notification.permission === "granted");
				if (existing) say("Notifications are on for this device.");
			})
			.catch(() => say("Couldn't set up notifications in this browser."));

		on.addEventListener("click", async () => {
			on.setAttribute("aria-busy", "true");
			try {
				const permission = await Notification.requestPermission();
				if (permission !== "granted") {
					say(
						`Notifications are blocked for ${location.host}. You can allow them in your browser's site settings.`,
					);
					return;
				}
				const registration = await navigator.serviceWorker.ready;
				const subscription = await registration.pushManager.subscribe({
					userVisibleOnly: true,
					applicationServerKey: fromBase64url(section.dataset.key),
				});
				await post("/account/push", subscription.toJSON());
				show(true);
				say("Notifications are on for this device.");
			} catch {
				say("Couldn't turn on notifications. Try again in a moment.");
			} finally {
				on.removeAttribute("aria-busy");
			}
		});

		off.addEventListener("click", async () => {
			const registration = await navigator.serviceWorker.ready;
			const subscription = await registration.pushManager.getSubscription();
			if (subscription) {
				await post("/account/push/remove", { endpoint: subscription.endpoint }).catch(() => {});
				await subscription.unsubscribe();
			}
			show(false);
			say("Notifications are off for this device.");
		});
	}
}
