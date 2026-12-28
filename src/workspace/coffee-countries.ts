// Mirrored in the frontend (src/lib/origins.ts): both must split alike, or a
// client and the cloud would disagree about the same upgraded bean.
const COFFEE_COUNTRIES = [
	"Angola",
	"Australia",
	"Bolivia",
	"Brazil",
	"Burundi",
	"Cameroon",
	"China",
	"Colombia",
	"Congo",
	"Costa Rica",
	"Cuba",
	"DR Congo",
	"Dominican Republic",
	"East Timor",
	"Ecuador",
	"El Salvador",
	"Ethiopia",
	"Guatemala",
	"Haiti",
	"Honduras",
	"India",
	"Indonesia",
	"Ivory Coast",
	"Jamaica",
	"Kenya",
	"Laos",
	"Madagascar",
	"Malawi",
	"Mexico",
	"Myanmar",
	"Nepal",
	"Nicaragua",
	"Panama",
	"Papua New Guinea",
	"Peru",
	"Philippines",
	"Rwanda",
	"Sri Lanka",
	"Taiwan",
	"Tanzania",
	"Thailand",
	"Timor-Leste",
	"Togo",
	"Uganda",
	"United States",
	"Venezuela",
	"Vietnam",
	"Yemen",
	"Zambia",
	"Zimbabwe",
];

const fold = (text: string) =>
	text
		.normalize("NFD")
		.replace(/\p{Diacritic}/gu, "")
		.trim()
		.toLowerCase();

const BY_NAME = new Map(COFFEE_COUNTRIES.map((name) => [fold(name), name]));

// A known country is spelled one way; every other entry is kept as a region.
export function splitOrigin(entries: readonly unknown[]) {
	const origin: unknown[] = [];
	const region: unknown[] = [];
	for (const entry of entries) {
		const country =
			typeof entry === "string" ? BY_NAME.get(fold(entry)) : undefined;
		if (!country) region.push(entry);
		else if (!origin.includes(country)) origin.push(country);
	}
	return { origin, region };
}
