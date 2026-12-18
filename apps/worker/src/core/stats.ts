/** How much Indebtio is used, for the operator on /admin. Only totals, nothing about anyone. */
export interface ProductCount {
	label: string;
	total: number;
	/** In the last 30 days. */
	recent: number;
}

export async function productCounts(db: D1Database): Promise<ProductCount[]> {
	const count = (label: string, from: string, at: string) =>
		`SELECT '${label}' AS label, COUNT(*) AS total,
		   COUNT(CASE WHEN ${at} > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days') THEN 1 END) AS recent
		 FROM ${from}`;
	const { results } = await db
		.prepare(
			[
				count("Accounts", "users", "created_at"),
				count("Debts recorded", "debts", "created_at"),
				count("Reminders sent", "nudges WHERE status = 'sent'", "sent_at"),
				count("Debts settled", "debts WHERE status = 'settled'", "closed_at"),
			].join(" UNION ALL "),
		)
		.all<ProductCount>();
	return results;
}
