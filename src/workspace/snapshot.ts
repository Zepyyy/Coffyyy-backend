import Ajv, { type ErrorObject } from "ajv";
import { splitOrigin } from "./coffee-countries";
import {
	type BREW_METHODS,
	SNAPSHOT_SCHEMA_VERSION,
	snapshotJsonSchema,
} from "./snapshot.schema";

type Row = Record<string, unknown>;

export type Snapshot = {
	schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION;
	beans: Row[];
	machines: Row[];
	brews: Row[];
	recipes: Row[];
};

export class SnapshotValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SnapshotValidationError";
	}
}

// A well-formed snapshot from an older schema: the client must upgrade first.
export class SnapshotOutdatedError extends Error {
	constructor(readonly schemaVersion: number) {
		super(
			`Client outdated: snapshot schema ${schemaVersion} is no longer accepted`,
		);
		this.name = "SnapshotOutdatedError";
	}
}

type BrewMethod = (typeof BREW_METHODS)[number];

const MOKA_KEYWORDS = ["moka", "bialetti", "stovetop"];
const POUR_OVER_KEYWORDS = [
	"pour",
	"v60",
	"chemex",
	"kalita",
	"filter",
	"drip",
	"origami",
];

// Legacy free-text Machine.type -> Brew method (case-insensitive contains).
// "espresso" wins, then the specific moka keywords, then the broader
// pour-over ones; unknown text reads as espresso. Mirrored in the frontend.
export function methodFromMachineType(type: unknown): BrewMethod {
	const text = typeof type === "string" ? type.toLowerCase() : "";
	const has = (keywords: string[]) => keywords.some((k) => text.includes(k));
	if (text.includes("espresso")) return "espresso";
	if (has(MOKA_KEYWORDS)) return "moka";
	if (has(POUR_OVER_KEYWORDS)) return "pour-over";
	return "espresso";
}

const isRow = (value: unknown): value is Row =>
	!!value && typeof value === "object" && !Array.isArray(value);

// Validated JSON has no cycles or non-JSON object types. Compare numbers
// as JSON does (-0 equals 0), independent of prototypes and object key order.
function equalJson(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (Array.isArray(a))
		return (
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((entry, i) => equalJson(entry, b[i]))
		);
	if (!isRow(a) || !isRow(b)) return false;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every((key) => equalJson(a[key], b[key]))
	);
}

// Malformed entries pass through so validation reports them.
const mapRows = (value: unknown, upgrade: (row: Row) => Row): unknown[] =>
	Array.isArray(value)
		? value.map((row: unknown) => (isRow(row) ? upgrade(row) : row))
		: [];

// Pure upgrade to the current schema; anything else is returned untouched.
// v1 -> v2 is the only other step that rewrites rows: v2 -> v3 only added
// optional recipe `pours`.
export function upgradeSnapshot(value: unknown): unknown {
	if (!isRow(value)) return value;
	if (value.schemaVersion === 1) return withRegions(upgradeV1(value));
	if (value.schemaVersion === 2 || value.schemaVersion === 3)
		return withRegions(value);
	// v4 -> v5 only adds the optional bean `crest`.
	if (value.schemaVersion === 4)
		return { ...value, schemaVersion: SNAPSHOT_SCHEMA_VERSION };
	return value;
}

// v3 -> v4: `origin` held countries and regions together. `bags` is optional.
function withRegions(value: Row): Row {
	return {
		...value,
		schemaVersion: SNAPSHOT_SCHEMA_VERSION,
		beans: Array.isArray(value.beans)
			? mapRows(value.beans, (bean) =>
					Array.isArray(bean.origin)
						? { ...bean, ...splitOrigin(bean.origin as unknown[]) }
						: bean,
				)
			: value.beans,
	};
}

function upgradeV1(value: Row): Row {
	// Early v1 only required IDs. Fill unset fields without replacing supplied
	// values. A brew without a usable date cannot be reconstructed safely.
	const beans = mapRows(value.beans, (bean) => ({
		name: "",
		rating: 0,
		roastLevel: 0,
		origin: [],
		process: [],
		variety: [],
		brand: "",
		flavors: [],
		status: "",
		dominantNote: "",
		botanic: "",
		designation: "",
		finished: false,
		...bean,
	}));
	const methods = new Map<unknown, BrewMethod>();
	const machines = mapRows(value.machines, ({ type, ...machine }) => {
		const method = methodFromMachineType(type);
		methods.set(machine.localId, method);
		return {
			name: "",
			brand: "",
			purchaseDate: "",
			model: "",
			grindRange: "",
			capacity: "",
			...machine,
			method,
		};
	});
	const brews = mapRows(value.brews, ({ espressoWeight, ...brew }) => ({
		...brew,
		method: methods.get(brew.machineLocalId) ?? "espresso",
		brewWeight: espressoWeight,
	}));
	return { ...value, beans, machines, brews, recipes: [] };
}

const validateSchema = new Ajv({
	removeAdditional: true,
}).compile<Snapshot>(snapshotJsonSchema);

// Older clients don't know pours, regions, bags or crests and would drop them
// on push.
const OUTDATED_SCHEMA_VERSIONS: unknown[] = [1, 2, 3, 4];

const COLLECTIONS = ["beans", "machines", "brews", "recipes"] as const;

// JSONB cannot hold NUL or lone surrogates; PostgreSQL would fail the save.
function assertStorable(row: Row, at: string) {
	for (const [field, value] of Object.entries(row))
		for (const text of Array.isArray(value) ? value : [value])
			if (
				typeof text === "string" &&
				(text.includes("\0") || /\p{Surrogate}/u.test(text))
			)
				throw new SnapshotValidationError(`Invalid ${field} in ${at}`);
}

type Pour = { atSeconds: number; fraction: number };

// Mirrors the frontend pourScheduleError: V60 only, first pour at 0s,
// strictly increasing times and cumulative fractions, ending at 100%.
function validPourSchedule(pours: Pour[], method: unknown) {
	if (method !== "pour-over" || pours[0]?.atSeconds !== 0) return false;
	return (
		pours.every(
			(pour, index) =>
				index === 0 ||
				(pour.atSeconds > pours[index - 1].atSeconds &&
					pour.fraction > pours[index - 1].fraction),
		) &&
		pours[0].fraction > 0 &&
		pours[pours.length - 1].fraction === 1
	);
}

type Bag = { startedAt: string; roastedOn?: string; emptiedAt?: string };

const validBags = (bags: Bag[]) =>
	bags.every((bag) =>
		Object.values(bag).every((date) => !Number.isNaN(Date.parse(date))),
	);

const emptySnapshot = (): Snapshot => ({
	schemaVersion: SNAPSHOT_SCHEMA_VERSION,
	beans: [],
	machines: [],
	brews: [],
	recipes: [],
});

export class SnapshotDocument {
	// Accepts the current schema only. Older snapshots are rejected before Ajv
	// runs, so `removeAdditional` never silently strips their legacy fields.
	validate(value: unknown): Snapshot {
		if (isRow(value) && OUTDATED_SCHEMA_VERSIONS.includes(value.schemaVersion))
			throw new SnapshotOutdatedError(value.schemaVersion as number);
		const snapshot = this.check(value);
		// Rules older saves never had to meet. Enforcing them on stored data
		// would make it unreadable.
		for (const [index, recipe] of snapshot.recipes.entries()) {
			if (!String(recipe.name).trim())
				throw new SnapshotValidationError(`Invalid name in recipes[${index}]`);
			if (Number.isNaN(Date.parse(String(recipe.createdAt))))
				throw new SnapshotValidationError(
					`Invalid createdAt in recipes[${index}]`,
				);
		}
		for (const [index, bean] of snapshot.beans.entries())
			if (!validBags((bean.bags ?? []) as Bag[]))
				throw new SnapshotValidationError(`Invalid bags in beans[${index}]`);
		for (const key of COLLECTIONS)
			for (const [index, row] of snapshot[key].entries())
				assertStorable(row, `${key}[${index}]`);
		return snapshot;
	}

	fromStored(value: unknown): Snapshot {
		if (value === null) return emptySnapshot();
		return this.check(upgradeSnapshot(value));
	}

	private check(value: unknown): Snapshot {
		const snapshot = structuredClone(value);
		if (!validateSchema(snapshot))
			throw new SnapshotValidationError(
				this.schemaErrorMessage(validateSchema.errors?.[0]),
			);
		const beanIds = this.uniqueIds(snapshot, "beans");
		const machineIds = this.uniqueIds(snapshot, "machines");
		this.uniqueIds(snapshot, "recipes");
		this.uniqueIds(snapshot, "brews");
		const recipeMethods = new Map(
			snapshot.recipes.map((recipe) => [
				recipe.localId as string,
				recipe.method,
			]),
		);
		for (const [index, recipe] of snapshot.recipes.entries()) {
			if (
				recipe.beanLocalId !== undefined &&
				!beanIds.has(recipe.beanLocalId as string)
			)
				throw new SnapshotValidationError(
					`Invalid recipe relationship in recipes[${index}]`,
				);
			if (
				recipe.pours !== undefined &&
				!validPourSchedule(recipe.pours as Pour[], recipe.method)
			)
				throw new SnapshotValidationError(
					`Invalid pour schedule in recipes[${index}]`,
				);
		}
		for (const [index, brew] of snapshot.brews.entries()) {
			if (Number.isNaN(Date.parse(String(brew.date))))
				throw new SnapshotValidationError(
					`Invalid brew date in brews[${index}]`,
				);
			for (const [field, ids] of [
				["beanLocalId", beanIds],
				["machineLocalId", machineIds],
				["recipeLocalId", recipeMethods],
			] as const)
				if (brew[field] !== undefined && !ids.has(brew[field] as string))
					throw new SnapshotValidationError(
						`Invalid brew relationship in brews[${index}]`,
					);
			if (
				brew.recipeLocalId !== undefined &&
				recipeMethods.get(brew.recipeLocalId as string) !== brew.method
			)
				throw new SnapshotValidationError(
					`Brew method differs from recipe in brews[${index}]`,
				);
		}
		return snapshot;
	}

	// Only top-level collections are unordered. Pours and other nested
	// arrays stay ordered, while object key order is irrelevant to JSONB.
	equivalent(left: Snapshot, right: Snapshot) {
		if (left.schemaVersion !== right.schemaVersion) return false;
		for (const key of COLLECTIONS) {
			if (left[key].length !== right[key].length) return false;
			const byId = new Map(left[key].map((row) => [row.localId, row]));
			for (const row of right[key]) {
				if (!equalJson(byId.get(row.localId), row)) return false;
			}
		}
		return true;
	}

	private schemaErrorMessage(error: ErrorObject | undefined) {
		const path = error?.instancePath.split("/").slice(1) ?? [];
		if (path[0] === "schemaVersion")
			return `Unsupported snapshot schema (expected ${SNAPSHOT_SCHEMA_VERSION})`;
		const [collection, index, field] = path;
		if (index === undefined) return "Invalid workspace snapshot";
		const missing = error?.params.missingProperty as string | undefined;
		return `Invalid ${field ?? missing ?? "row"} in ${collection}[${index}]`;
	}

	private uniqueIds(
		snapshot: Snapshot,
		collection: (typeof COLLECTIONS)[number],
	) {
		const ids = new Set<string>();
		for (const [index, row] of snapshot[collection].entries()) {
			const id = row.localId as string;
			if (!id || ids.has(id))
				throw new SnapshotValidationError(
					`Duplicate or missing localId in ${collection}[${index}]`,
				);
			ids.add(id);
		}
		return ids;
	}
}
