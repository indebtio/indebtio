/** Lowercase, without accents or extra spaces, so "Søren" matches "soren". */
export function normalizeName(name: string): string {
	return name
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.replace(/ø/gi, "o")
		.replace(/æ/gi, "ae")
		.replace(/ß/g, "ss")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();
}
