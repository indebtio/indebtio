// Indebtio's service worker: shows push notifications and opens their page when tapped.
// The payload is { title, body, url?, tag? } (src/core/push.ts).

self.addEventListener("push", (event) => {
	let data = { title: "Indebtio", body: "Ask your assistant what's new." };
	try {
		if (event.data) data = event.data.json();
	} catch {
		// Keep the default text.
	}
	event.waitUntil(
		self.registration.showNotification(data.title, {
			body: data.body,
			tag: data.tag,
			icon: "/apple-touch-icon.png",
			data: { url: data.url || "/account" },
		}),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const url = new URL(event.notification.data?.url || "/account", self.location.origin).href;
	event.waitUntil(
		self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
			const open = windows.find((w) => w.url === url);
			return open ? open.focus() : self.clients.openWindow(url);
		}),
	);
});
