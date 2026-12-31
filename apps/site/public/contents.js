// The docs menu: beside the text on wide screens, folded above it on narrow ones. Open without
// JavaScript. Loaded without defer, so the menu doesn't jump while the page loads.
if (matchMedia("(max-width: 899px)").matches) {
	document.querySelector("[data-contents]").open = false;
}
