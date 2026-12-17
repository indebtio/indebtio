// The reminder share page: copy the message, or hand it to the phone's share sheet.

const message = document.querySelector("[data-message]");
const status = document.querySelector("[data-share-status]");
const say = (text) => {
	if (status) {
		status.textContent = text;
		status.hidden = false;
	}
};

document.querySelector("[data-copy]")?.addEventListener("click", async () => {
	try {
		await navigator.clipboard.writeText(message.value);
		say("Copied. Paste it into your chat with them.");
	} catch {
		message.select();
		say("Couldn't copy automatically. The message is selected; copy it yourself.");
	}
});

const share = document.querySelector("[data-share]");
if (share && navigator.share) {
	share.hidden = false;
	share.addEventListener("click", () => {
		navigator.share({ text: message.value }).catch(() => {});
	});
}
