/** @jsxImportSource hono/jsx */
/** How to pay the creditor, on the debt page. Shown only once the code is entered. */
import { balanceMinor, type DebtWithBalance } from "../core/debts.ts";
import { formatMoney } from "../core/money.ts";
import { payDetails, qrPath, sepaQr } from "../core/pay.ts";
import type { User } from "../db/users.ts";

/** An IBAN in groups of four, as banks print it. */
export const spaced = (iban: string) => iban.replace(/(.{4})(?=.)/g, "$1 ");

export function HowToPay(props: { debt: DebtWithBalance; creditor: User }) {
	const { debt, creditor } = props;
	const pay = payDetails(creditor);
	if (!pay) return null;
	const name = creditor.display_name;
	const left = balanceMinor(debt);
	const scan = sepaQr(pay, left, debt.currency, debt.note ?? `Paid back to ${name}`);
	const qr = scan ? qrPath(scan) : null;
	return (
		<section class="section" id="pay" aria-labelledby="how-to-pay-title">
			<h2 id="how-to-pay-title">How to pay {name}</h2>
			<dl class="facts">
				{pay.iban && (
					<>
						<div>
							<dt>Name</dt>
							<dd>{pay.name}</dd>
						</div>
						<div>
							<dt>IBAN</dt>
							<dd class="mono pay-iban">{spaced(pay.iban)}</dd>
						</div>
					</>
				)}
				{pay.note && (
					<div>
						<dt>{pay.iban || pay.link ? "Or" : "How"}</dt>
						<dd>{pay.note}</dd>
					</div>
				)}
			</dl>
			{qr && (
				<figure class="pay-qr">
					<svg
						viewBox={`0 0 ${qr.size} ${qr.size}`}
						role="img"
						aria-label={`QR code for a bank transfer of ${formatMoney(left, debt.currency)}`}
						shape-rendering="crispEdges"
					>
						<path fill="#fff" d={`M0 0h${qr.size}v${qr.size}H0z`} />
						<path fill="#000" d={qr.path} />
					</svg>
					<figcaption class="hint">
						Scan it in your banking app to fill in a transfer of {formatMoney(left, debt.currency)}.
						You can change the amount there.
					</figcaption>
				</figure>
			)}
			{pay.link && (
				<a class="button secondary wide" href={pay.link} rel="noopener noreferrer nofollow">
					Pay with {new URL(pay.link).hostname.replace(/^www\./, "")}
				</a>
			)}
			<p class="hint">
				{name} wrote this. Indebtio doesn't handle the money and can't check the details, so ask{" "}
				{name} if anything looks different from what you know. After paying, choose "I've paid"
				below.
			</p>
		</section>
	);
}
