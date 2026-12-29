import { bean } from "../../test/bean.fixture";
import {
	methodFromMachineType,
	SnapshotDocument,
	SnapshotOutdatedError,
	SnapshotValidationError,
	upgradeSnapshot,
} from "./snapshot";

const omit = <T extends object, K extends keyof T>(row: T, key: K) =>
	Object.fromEntries(
		Object.entries(row).filter(([name]) => name !== key),
	) as Omit<T, K>;

const validSnapshot = {
	schemaVersion: 5 as const,
	beans: [bean],
	machines: [
		{
			localId: "machine-1",
			name: "Linea Mini",
			brand: "",
			method: "espresso",
			purchaseDate: "",
			model: "",
			grindRange: "",
			capacity: "",
		},
	],
	brews: [
		{
			localId: "brew-1",
			method: "espresso",
			beanLocalId: "bean-1",
			machineLocalId: "machine-1",
			recipeLocalId: "recipe-1",
			beanWeight: 18,
			brewWeight: 36,
			extractionTime: "30",
			flow: "",
			overallRating: 4,
			tasteScore: 1,
			strengthScore: 0,
			grindSize: 12,
			notes: "",
			date: "2026-07-31T00:00:00.000Z",
		},
	],
	recipes: [
		{
			localId: "recipe-1",
			name: "Ethiopia · 1:2",
			method: "espresso",
			beanLocalId: "bean-1",
			beanWeight: 18,
			brewWeight: 36,
			grindSize: 12,
			extractionTime: "28",
			createdAt: "2026-07-30T00:00:00.000Z",
		},
	],
};

const v1Snapshot = {
	schemaVersion: 1 as const,
	beans: [bean],
	machines: [
		{
			localId: "machine-1",
			name: "Linea Mini",
			brand: "",
			type: "Espresso machine",
			purchaseDate: "",
			model: "",
			grindRange: "",
			capacity: "",
		},
		{
			localId: "machine-2",
			name: "V60",
			brand: "",
			type: "POUR-OVER",
			purchaseDate: "",
			model: "",
			grindRange: "",
			capacity: "",
		},
	],
	brews: [
		{
			localId: "brew-1",
			beanLocalId: "bean-1",
			machineLocalId: "machine-2",
			beanWeight: 15,
			espressoWeight: 250,
			grindSize: 20,
			date: "2026-07-31T00:00:00.000Z",
		},
		{
			localId: "brew-2",
			beanLocalId: "bean-1",
			beanWeight: 18,
			espressoWeight: 36,
			grindSize: 12,
			date: "2026-07-31T00:00:00.000Z",
		},
	],
};

describe("upgradeSnapshot", () => {
	it.each([
		["Espresso machine", "espresso"],
		["Pour-over", "pour-over"],
		["v60 pour over", "pour-over"],
		["Bialetti MOKA pot", "moka"],
		["espresso / moka", "espresso"],
		["Hario V60", "pour-over"],
		["Chemex 6-cup", "pour-over"],
		["Kalita Wave", "pour-over"],
		["Filter", "pour-over"],
		["Drip brewer", "pour-over"],
		["Origami dripper", "pour-over"],
		["Bialetti Venus", "moka"],
		["Stovetop", "moka"],
		["Stovetop drip", "moka"],
		["Espresso / V60", "espresso"],
		["Stovetop espresso maker", "espresso"],
		["French press", "espresso"],
		["", "espresso"],
		[undefined, "espresso"],
	])("maps machine type %p to %p", (type, method) => {
		expect(methodFromMachineType(type)).toBe(method);
	});

	it("upgrades v1 to v5 without mutating input", () => {
		const input = structuredClone(v1Snapshot);
		const upgraded = upgradeSnapshot(input) as typeof validSnapshot;
		expect(input).toEqual(v1Snapshot);
		expect(upgraded.schemaVersion).toBe(5);
		expect(upgraded.recipes).toEqual([]);
		expect(upgraded.machines.map((machine) => machine.method)).toEqual([
			"espresso",
			"pour-over",
		]);
		expect(upgraded.machines[0]).not.toHaveProperty("type");
		expect(upgraded.brews[0]).toMatchObject({
			method: "pour-over",
			brewWeight: 250,
		});
		expect(upgraded.brews[0]).not.toHaveProperty("espressoWeight");
		expect(upgraded.brews[1]).toMatchObject({
			method: "espresso",
			brewWeight: 36,
		});
	});

	it.each([2, 3])("upgrades v%i, splitting countries from regions", (v) => {
		const old = {
			...validSnapshot,
			schemaVersion: v,
			beans: [
				{
					...omit(bean, "region"),
					origin: ["Antigua", "guatemala", "Costa rica", "Yirgacheff"],
				},
			],
		};
		const before = structuredClone(old);
		const upgraded = upgradeSnapshot(old);
		expect(old).toEqual(before);
		expect(upgraded).toEqual({
			...validSnapshot,
			beans: [
				{
					...bean,
					origin: ["Guatemala", "Costa Rica"],
					region: ["Antigua", "Yirgacheff"],
				},
			],
		});
		expect(new SnapshotDocument().validate(upgraded)).toEqual(upgraded);
	});

	it("leaves current and non-snapshot values untouched", () => {
		expect(upgradeSnapshot(validSnapshot)).toBe(validSnapshot);
		expect(upgradeSnapshot(null)).toBeNull();
	});
});

describe("SnapshotDocument", () => {
	const document = new SnapshotDocument();

	it("returns an empty snapshot for missing stored data", () => {
		expect(document.fromStored(null)).toEqual({
			schemaVersion: 5,
			beans: [],
			machines: [],
			brews: [],
			recipes: [],
		});
	});

	it("reads stored v2 snapshots as v5", () => {
		expect(document.fromStored({ ...validSnapshot, schemaVersion: 2 })).toEqual(
			validSnapshot,
		);
	});

	it("reads stored v4 snapshots as v5, bags included", () => {
		const beans = [
			{ ...bean, bags: [{ startedAt: "2026-12-28T08:00:00.000Z" }] },
		];
		expect(
			document.fromStored({ ...validSnapshot, beans, schemaVersion: 4 }),
		).toEqual({ ...validSnapshot, beans });
	});

	it("reads stored v1 snapshots as v5", () => {
		const stored = document.fromStored(v1Snapshot);
		expect(stored.schemaVersion).toBe(5);
		expect(stored.recipes).toEqual([]);
		expect(stored.brews[0]).toMatchObject({
			method: "pour-over",
			brewWeight: 250,
		});
	});

	it("keeps reading stored snapshots that predate newer rules", () => {
		const v1 = document.fromStored({
			...v1Snapshot,
			transient: true,
			beans: [{ ...bean, tastingNotes: ["Plum"] }],
			machines: [{ ...v1Snapshot.machines[0], induction: true }],
			brews: [],
			recipes: [{ invalid: true }],
		});
		expect(v1.beans).toEqual([bean]);
		expect(v1.machines[0]).not.toHaveProperty("induction");
		expect(v1.recipes).toEqual([]);

		const recipe = { ...validSnapshot.recipes[0], name: " ", createdAt: "" };
		const v3 = { ...validSnapshot, recipes: [recipe] };
		expect(document.fromStored(v3).recipes).toEqual([recipe]);
		expect(() => document.validate(v3)).toThrow(
			new SnapshotValidationError("Invalid name in recipes[0]"),
		);
		expect(() =>
			document.validate({ ...v3, recipes: [{ ...recipe, name: "Ok" }] }),
		).toThrow(new SnapshotValidationError("Invalid createdAt in recipes[0]"));
	});

	it("reports malformed stored rows instead of dropping them", () => {
		expect(() =>
			document.fromStored({ ...v1Snapshot, beans: [bean, null] }),
		).toThrow(SnapshotValidationError);
	});

	it("rejects text PostgreSQL cannot store", () => {
		const save = (patch: object) =>
			document.validate({ ...validSnapshot, beans: [{ ...bean, ...patch }] });
		expect(() => save({ name: "a\0b" })).toThrow(
			new SnapshotValidationError("Invalid name in beans[0]"),
		);
		expect(() => save({ origin: ["\ud800"] })).toThrow(
			new SnapshotValidationError("Invalid origin in beans[0]"),
		);
		expect(() => save({ name: "☕ \u{1f600} é" })).not.toThrow();
	});

	it("accepts a valid v5 snapshot", () => {
		expect(document.validate(validSnapshot)).toEqual(validSnapshot);
	});

	it.each([1, 2, 3, 4])(
		"rejects v%i snapshots as outdated",
		(schemaVersion) => {
			expect(() =>
				document.validate({ ...validSnapshot, schemaVersion }),
			).toThrow(new SnapshotOutdatedError(schemaVersion));
		},
	);

	describe("crest", () => {
		const save = (crest: unknown) =>
			document.validate({ ...validSnapshot, beans: [{ ...bean, crest }] })
				.beans[0].crest;

		it("keeps a drawing, a cloth, or both", () => {
			for (const crest of [
				{ drawing: "pear", cloth: "iris" },
				{ cloth: "iris" },
				{},
			])
				expect(save(crest)).toEqual(crest);
		});

		it.each([["iris"], [{ cloth: "" }], [{ cloth: 3 }], [{ drawing: "a\0" }]])(
			"rejects %j",
			(crest) => {
				expect(() => save(crest)).toThrow(
					new SnapshotValidationError("Invalid crest in beans[0]"),
				);
			},
		);
	});

	describe("bags", () => {
		const save = (bag: object) =>
			document.validate({
				...validSnapshot,
				beans: [{ ...bean, bags: [bag] }],
			}).beans[0].bags;
		const startedAt = "2026-12-28T08:00:00.000Z";

		it("keeps every date of a bag", () => {
			const bag = {
				startedAt,
				roastedOn: "2026-12-14",
				emptiedAt: "2027-01-10T08:00:00.000Z",
			};
			expect(save(bag)).toEqual([bag]);
			expect(save({ startedAt })).toEqual([{ startedAt }]);
		});

		it.each([
			["no start", {}],
			["a start without a time", { startedAt: "2026-12-28" }],
			["an impossible roast date", { startedAt, roastedOn: "2026-13-45" }],
			["a roast date in words", { startedAt, roastedOn: "last week" }],
		])("rejects %s", (_label, bag) => {
			expect(() => save(bag)).toThrow(
				new SnapshotValidationError("Invalid bags in beans[0]"),
			);
		});
	});

	it("keeps a brew's starterPours flag", () => {
		const brew = { ...validSnapshot.brews[0], starterPours: true };
		expect(
			document.validate({ ...validSnapshot, brews: [brew] }).brews[0],
		).toEqual(brew);
	});

	describe("recipe pours", () => {
		const v60 = {
			...validSnapshot.recipes[0],
			method: "pour-over",
			pours: [
				{ atSeconds: 0, fraction: 0.25 },
				{ atSeconds: 45, fraction: 0.5 },
				{ atSeconds: 105, fraction: 1 },
			],
		};
		const withRecipe = (recipe: object) => ({
			...validSnapshot,
			brews: [],
			recipes: [recipe],
		});

		it("accepts a valid V60 schedule", () => {
			expect(document.validate(withRecipe(v60)).recipes[0]).toEqual(v60);
		});

		it.each([
			["on an espresso recipe", { ...v60, method: "espresso" }],
			[
				"not starting at 0s",
				{ ...v60, pours: [{ atSeconds: 5, fraction: 1 }] },
			],
			[
				"with non-increasing times",
				{
					...v60,
					pours: [
						{ atSeconds: 0, fraction: 0.5 },
						{ atSeconds: 0, fraction: 1 },
					],
				},
			],
			[
				"with non-increasing fractions",
				{
					...v60,
					pours: [
						{ atSeconds: 0, fraction: 0.5 },
						{ atSeconds: 30, fraction: 0.5 },
						{ atSeconds: 60, fraction: 1 },
					],
				},
			],
			[
				"not ending at 100%",
				{ ...v60, pours: [{ atSeconds: 0, fraction: 0.9 }] },
			],
			[
				"with a zero first fraction",
				{
					...v60,
					pours: [
						{ atSeconds: 0, fraction: 0 },
						{ atSeconds: 10, fraction: 1 },
					],
				},
			],
		])("rejects a schedule %s", (_label, recipe) => {
			expect(() => document.validate(withRecipe(recipe))).toThrow(
				new SnapshotValidationError("Invalid pour schedule in recipes[0]"),
			);
		});

		it.each([
			["empty", []],
			["fractional seconds", [{ atSeconds: 0.5, fraction: 1 }]],
			["fraction over 1", [{ atSeconds: 0, fraction: 1.5 }]],
			["missing fraction", [{ atSeconds: 0 }]],
		])("rejects malformed pours (%s)", (_label, pours) => {
			expect(() => document.validate(withRecipe({ ...v60, pours }))).toThrow(
				new SnapshotValidationError("Invalid pours in recipes[0]"),
			);
		});
	});

	it("rejects v1 snapshots as outdated before stripping fields", () => {
		expect(() => document.validate(v1Snapshot)).toThrow(
			new SnapshotOutdatedError(1),
		);
		expect(() => document.validate(v1Snapshot)).toThrow(
			"Client outdated: snapshot schema 1 is no longer accepted",
		);
	});

	it("rejects invalid fields and relationships", () => {
		expect(() =>
			document.validate({
				...validSnapshot,
				beans: [{ ...bean, rating: "bad" }],
			}),
		).toThrow(new SnapshotValidationError("Invalid rating in beans[0]"));
		expect(() =>
			document.validate({
				...validSnapshot,
				brews: [{ ...validSnapshot.brews[0], beanLocalId: "missing" }],
			}),
		).toThrow(
			new SnapshotValidationError("Invalid brew relationship in brews[0]"),
		);
		expect(() =>
			document.validate({
				...validSnapshot,
				brews: [{ ...validSnapshot.brews[0], recipeLocalId: "missing" }],
			}),
		).toThrow(
			new SnapshotValidationError("Invalid brew relationship in brews[0]"),
		);
		expect(() =>
			document.validate({
				...validSnapshot,
				recipes: [{ ...validSnapshot.recipes[0], beanLocalId: "missing" }],
			}),
		).toThrow(
			new SnapshotValidationError("Invalid recipe relationship in recipes[0]"),
		);
	});

	it("rejects a brew whose method differs from its recipe", () => {
		expect(() =>
			document.validate({
				...validSnapshot,
				recipes: [{ ...validSnapshot.recipes[0], method: "pour-over" }],
			}),
		).toThrow(
			new SnapshotValidationError(
				"Brew method differs from recipe in brews[0]",
			),
		);
	});

	it("rejects moka recipes, empty recipe names, and bad method values", () => {
		expect(() =>
			document.validate({
				...validSnapshot,
				brews: [],
				recipes: [{ ...validSnapshot.recipes[0], method: "moka" }],
			}),
		).toThrow(new SnapshotValidationError("Invalid method in recipes[0]"));
		expect(() =>
			document.validate({
				...validSnapshot,
				recipes: [{ ...validSnapshot.recipes[0], name: "" }],
			}),
		).toThrow(new SnapshotValidationError("Invalid name in recipes[0]"));
		expect(() =>
			document.validate({
				...validSnapshot,
				brews: [{ ...validSnapshot.brews[0], heat: "hot" }],
			}),
		).toThrow(new SnapshotValidationError("Invalid heat in brews[0]"));
		expect(() =>
			document.validate({
				...validSnapshot,
				machines: [omit(validSnapshot.machines[0], "method")],
			}),
		).toThrow(new SnapshotValidationError("Invalid method in machines[0]"));
	});

	it("requires the recipes collection", () => {
		expect(() =>
			document.validate({ ...omit(validSnapshot, "recipes"), brews: [] }),
		).toThrow(new SnapshotValidationError("Invalid workspace snapshot"));
	});

	it("strips fields outside the contract without mutating input", () => {
		const input = {
			...validSnapshot,
			beans: [{ ...bean, serverRevision: 3 }],
		};
		expect(document.validate(input).beans[0]).not.toHaveProperty(
			"serverRevision",
		);
		expect(input.beans[0]).toHaveProperty("serverRevision", 3);
	});

	it("reports missing fields and bad enums by field name", () => {
		expect(() =>
			document.validate({ ...validSnapshot, beans: [omit(bean, "name")] }),
		).toThrow(new SnapshotValidationError("Invalid name in beans[0]"));
		expect(() =>
			document.validate({
				...validSnapshot,
				beans: [{ ...bean, designation: "Pure origin" }],
			}),
		).toThrow(new SnapshotValidationError("Invalid designation in beans[0]"));
		expect(() =>
			document.validate({ ...validSnapshot, schemaVersion: 6 }),
		).toThrow(
			new SnapshotValidationError("Unsupported snapshot schema (expected 5)"),
		);
	});

	it("accepts an unset dominant note", () => {
		expect(() =>
			document.validate({
				...validSnapshot,
				beans: [{ ...bean, dominantNote: "" }],
			}),
		).not.toThrow();
	});

	it("points at the rejected row, not just the first", () => {
		const brew = validSnapshot.brews[0];
		const save = (last: object) =>
			document.validate({
				...validSnapshot,
				brews: [brew, { ...brew, localId: "brew-2" }, last],
			});
		const third = { ...brew, localId: "brew-3" };
		expect(() => save({ ...third, grindSize: "fine" })).toThrow(
			new SnapshotValidationError("Invalid grindSize in brews[2]"),
		);
		expect(() => save(omit(third, "grindSize"))).toThrow(
			new SnapshotValidationError("Invalid grindSize in brews[2]"),
		);
		expect(() => save({ ...third, date: "soon" })).toThrow(
			new SnapshotValidationError("Invalid brew date in brews[2]"),
		);
	});

	it("rejects duplicate local IDs", () => {
		expect(() =>
			document.validate({
				...validSnapshot,
				brews: [validSnapshot.brews[0], { ...validSnapshot.brews[0] }],
			}),
		).toThrow(
			new SnapshotValidationError("Duplicate or missing localId in brews[1]"),
		);
		expect(() =>
			document.validate({
				...validSnapshot,
				recipes: [validSnapshot.recipes[0], { ...validSnapshot.recipes[0] }],
			}),
		).toThrow(
			new SnapshotValidationError("Duplicate or missing localId in recipes[1]"),
		);
	});

	it("compares equivalent snapshots regardless of row or key order", () => {
		const beanless = omit(
			{ ...validSnapshot.recipes[0], localId: "recipe-2" },
			"beanLocalId",
		);
		const withTwo = {
			...validSnapshot,
			recipes: [validSnapshot.recipes[0], beanless],
		};
		const reordered = {
			...withTwo,
			beans: [Object.fromEntries(Object.entries(bean).reverse())],
			recipes: [...withTwo.recipes].reverse(),
		};
		expect(document.equivalent(withTwo, reordered)).toBe(true);
	});

	it("treats pour order and extra fields as differences", () => {
		const withRecipe = (patch: object) => ({
			...validSnapshot,
			recipes: [{ ...validSnapshot.recipes[0], ...patch }],
		});
		const pours = [
			{ atSeconds: 0, fraction: 0.5 },
			{ atSeconds: 30, fraction: 1 },
		];
		expect(
			document.equivalent(
				withRecipe({ pours }),
				withRecipe({ pours: [...pours].reverse() }),
			),
		).toBe(false);
		expect(document.equivalent(withRecipe({}), withRecipe({ notes: "" }))).toBe(
			false,
		);
	});
});
