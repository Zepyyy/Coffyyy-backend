import { BadRequestException, ConflictException } from "@nestjs/common";
import { bean } from "../../test/bean.fixture";
import { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspaceService } from "./workspace.service";

describe("WorkspaceService", () => {
	const snapshot = {
		schemaVersion: 3 as const,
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
				beanWeight: 18,
				brewWeight: 36,
				extractionTime: "30s",
				flow: "",
				overallRating: 4,
				tasteScore: 1,
				strengthScore: 0,
				grindSize: 12,
				date: "2026-07-31T00:00:00.000Z",
			},
		],
		recipes: [] as Array<Record<string, unknown>>,
	};
	const v1Snapshot = {
		schemaVersion: 1 as const,
		beans: snapshot.beans,
		machines: [
			{
				localId: "machine-1",
				name: "Linea Mini",
				brand: "",
				type: "Moka",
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
				machineLocalId: "machine-1",
				beanWeight: 18,
				espressoWeight: 36,
				extractionTime: "30s",
				flow: "",
				overallRating: 4,
				tasteScore: 1,
				strengthScore: 0,
				grindSize: 12,
				date: "2026-07-31T00:00:00.000Z",
			},
		],
	};
	const update = jest.fn();
	const query = jest.fn();
	const service = new WorkspaceService({
		user: { update },
		$queryRaw: query,
	} as unknown as PrismaService);
	const miss = new Prisma.PrismaClientKnownRequestError("No matching row", {
		code: "P2025",
		clientVersion: "test",
	});

	beforeEach(() => {
		update.mockReset();
		query.mockReset();
	});

	it("loads a new workspace for the authenticated owner", async () => {
		query.mockResolvedValue([{ snapshot: null, snapshotVersion: 0 }]);
		expect(await service.getSnapshot(42)).toEqual({
			snapshot: {
				schemaVersion: 3,
				beans: [],
				machines: [],
				brews: [],
				recipes: [],
			},
			version: 0,
		});
		expect(query).toHaveBeenCalledWith(expect.anything(), null, 42);
	});

	it("skips decoding a matching version and returns a changed snapshot in one trip", async () => {
		query.mockResolvedValueOnce([{ snapshot: null, snapshotVersion: 9 }]);
		expect(await service.getSnapshot(7, 9)).toBeNull();
		expect(query).toHaveBeenCalledWith(expect.anything(), 9, 7);
		query.mockResolvedValueOnce([{ snapshot, snapshotVersion: 10 }]);
		expect(await service.getSnapshot(7, 9)).toEqual({ snapshot, version: 10 });
		expect(query).toHaveBeenCalledTimes(2);
	});

	it("atomically writes only validated fields and returns persisted data without a read", async () => {
		update.mockResolvedValue({ snapshot, snapshotVersion: 1 });
		const input = {
			...snapshot,
			transient: true,
			beans: [{ ...bean, debug: true }],
		};
		await expect(service.putSnapshot(7, input, "0")).resolves.toEqual({
			snapshot,
			version: 1,
		});
		expect(update).toHaveBeenCalledWith({
			where: { id: 7, snapshotVersion: 0 },
			data: { snapshot, snapshotVersion: { increment: 1 } },
			select: { snapshot: true, snapshotVersion: true },
		});
		expect(query).not.toHaveBeenCalled();
	});

	it.each([
		undefined,
		"",
		" ",
		"0x1",
		"1e2",
		"+2",
		"-1",
		"1.5",
		"2147483647",
		"9007199254740993",
	])(
		"rejects invalid or nonincrementable version %p before database access",
		async (version) => {
			await expect(service.putSnapshot(7, snapshot, version)).rejects.toThrow(
				BadRequestException,
			);
			expect(update).not.toHaveBeenCalled();
			expect(query).not.toHaveBeenCalled();
		},
	);

	it("does not mistake database failures for conditional misses", async () => {
		const failure = new Error("offline");
		update.mockRejectedValue(failure);
		await expect(service.putSnapshot(7, snapshot, "0")).rejects.toBe(failure);
		expect(query).not.toHaveBeenCalled();
	});

	it("distinguishes a missing owner from a stale document", async () => {
		update.mockRejectedValue(miss);
		query.mockResolvedValue([]);
		await expect(service.putSnapshot(7, snapshot, "1")).rejects.toEqual(
			new BadRequestException("Workspace not found"),
		);
	});

	it("rejects a stale replacement with a changed row", async () => {
		update.mockRejectedValue(miss);
		query.mockResolvedValue([
			{
				snapshot: { ...snapshot, beans: [{ ...bean, rating: 1 }] },
				snapshotVersion: 2,
			},
		]);
		await expect(service.putSnapshot(7, snapshot, "1")).rejects.toEqual(
			new ConflictException("Cloud snapshot changed"),
		);
	});

	it("returns the stored ordering on an equivalent retry with reordered rows and keys", async () => {
		const recipe = {
			name: "Espresso",
			method: "espresso",
			beanWeight: 18,
			brewWeight: 36,
			createdAt: "2026-07-30T00:00:00.000Z",
		};
		const stored = {
			...snapshot,
			beans: [bean, { ...bean, localId: "bean-2" }],
			machines: [
				...snapshot.machines,
				{ ...snapshot.machines[0], localId: "machine-2" },
			],
			brews: ["é", "e\u0301"].map((localId) => ({
				...snapshot.brews[0],
				localId,
			})),
			recipes: ["recipe-1", "recipe-2"].map((localId) => ({
				...recipe,
				localId,
			})),
		};
		const retry = {
			...stored,
			beans: [...stored.beans]
				.reverse()
				.map((row) => Object.fromEntries(Object.entries(row).reverse())),
			machines: [...stored.machines].reverse(),
			brews: [...stored.brews].reverse(),
			recipes: [...stored.recipes].reverse(),
		};
		update.mockRejectedValue(miss);
		query.mockResolvedValue([{ snapshot: stored, snapshotVersion: 2 }]);
		await expect(service.putSnapshot(7, retry, "1")).resolves.toEqual({
			snapshot: stored,
			version: 2,
		});
		expect(update).toHaveBeenCalledTimes(1);
		expect(query).toHaveBeenCalledTimes(1);
	});

	it("maps validation errors to bad requests before persistence", async () => {
		await expect(service.putSnapshot(7, {}, "0")).rejects.toEqual(
			new BadRequestException("Invalid workspace snapshot"),
		);
		expect(update).not.toHaveBeenCalled();
	});

	it("reads a stored v1 snapshot as v3", async () => {
		query.mockResolvedValue([{ snapshot: v1Snapshot, snapshotVersion: 3 }]);
		const result = await service.getSnapshot(7);
		expect(result?.version).toBe(3);
		expect(result?.snapshot.schemaVersion).toBe(3);
		expect(result?.snapshot.recipes).toEqual([]);
		expect(result?.snapshot.machines[0]).toMatchObject({ method: "moka" });
		expect(result?.snapshot.machines[0]).not.toHaveProperty("type");
		expect(result?.snapshot.brews[0]).toMatchObject({
			method: "moka",
			brewWeight: 36,
		});
		expect(result?.snapshot.brews[0]).not.toHaveProperty("espressoWeight");
	});

	it("rejects a v1 PUT as an outdated client with 409", async () => {
		await expect(service.putSnapshot(7, v1Snapshot, "0")).rejects.toEqual(
			new ConflictException(
				"Client outdated: snapshot schema 1 is no longer accepted",
			),
		);
		expect(update).not.toHaveBeenCalled();
	});

	it("accepts a retry equivalent to the upgraded stored v1 snapshot", async () => {
		update.mockRejectedValue(miss);
		query.mockResolvedValue([
			{
				snapshot: {
					...v1Snapshot,
					machines: [{ ...v1Snapshot.machines[0], type: "Espresso" }],
				},
				snapshotVersion: 2,
			},
		]);
		await expect(service.putSnapshot(7, snapshot, "1")).resolves.toEqual({
			snapshot,
			version: 2,
		});
	});

	it("reports unrecoverable legacy data without returning an empty workspace", async () => {
		query.mockResolvedValue([
			{
				snapshot: { ...v1Snapshot, brews: [{ localId: "brew-1" }] },
				snapshotVersion: 2,
			},
		]);
		const failure = new ConflictException("Stored snapshot needs repair");
		await expect(service.getSnapshot(7)).rejects.toEqual(failure);
		expect(update).not.toHaveBeenCalled();
		update.mockRejectedValue(miss);
		await expect(service.putSnapshot(7, snapshot, "1")).rejects.toEqual(
			failure,
		);
	});
});
