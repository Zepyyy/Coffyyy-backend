import {
	BadRequestException,
	ConflictException,
	Injectable,
} from "@nestjs/common";
import { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import {
	type Snapshot,
	SnapshotDocument,
	SnapshotOutdatedError,
	SnapshotValidationError,
} from "./snapshot";

type StoredSnapshot = { snapshot: unknown; snapshotVersion: number };

@Injectable()
export class WorkspaceService {
	private readonly snapshotDocument = new SnapshotDocument();

	constructor(private readonly prisma: PrismaService) {}

	async getSnapshot(userId: number, cachedVersion?: number) {
		// Avoid transferring the JSONB document on a cache hit without adding
		// a second round trip when a cached copy is stale.
		const [user] = await this.prisma.$queryRaw<StoredSnapshot[]>`
			SELECT "snapshotVersion",
				CASE WHEN "snapshotVersion" = ${cachedVersion ?? null}::integer
					THEN NULL ELSE "snapshot" END AS "snapshot"
			FROM "User" WHERE "id" = ${userId}
		`;
		if (!user) throw new BadRequestException("Workspace not found");
		if (user.snapshotVersion === cachedVersion) return null;
		return this.readStored(user);
	}

	async putSnapshot(userId: number, value: unknown, ifMatch?: string) {
		// Leave room for the increment in PostgreSQL's signed 32-bit column.
		if (!ifMatch || !/^\d+$/.test(ifMatch) || Number(ifMatch) >= 2147483647)
			throw new BadRequestException("If-Match snapshot version required");
		const snapshot = this.validateSnapshot(value);
		try {
			const updated = await this.prisma.user.update({
				where: { id: userId, snapshotVersion: Number(ifMatch) },
				data: {
					snapshot: snapshot as unknown as Prisma.InputJsonValue,
					snapshotVersion: { increment: 1 },
				},
				select: { snapshot: true, snapshotVersion: true },
			});
			return this.readStored(updated);
		} catch (error) {
			if (
				!(error instanceof Prisma.PrismaClientKnownRequestError) ||
				error.code !== "P2025"
			)
				throw error;
		}

		// A conditional miss can be an already committed write whose reply
		// was lost. Compare against the winner, including any schema upgrade.
		const latest = await this.getSnapshot(userId);
		if (latest && this.snapshotDocument.equivalent(latest.snapshot, snapshot))
			return latest;
		throw new ConflictException("Cloud snapshot changed");
	}

	private readStored({ snapshot, snapshotVersion }: StoredSnapshot) {
		try {
			return {
				snapshot: this.snapshotDocument.fromStored(snapshot),
				version: snapshotVersion,
			};
		} catch (error) {
			if (error instanceof SnapshotValidationError)
				throw new ConflictException("Stored snapshot needs repair");
			throw error;
		}
	}

	private validateSnapshot(value: unknown): Snapshot {
		try {
			return this.snapshotDocument.validate(value);
		} catch (error) {
			if (error instanceof SnapshotValidationError)
				throw new BadRequestException(error.message);
			// 409 like a version conflict, but the client must upgrade, not merge.
			if (error instanceof SnapshotOutdatedError)
				throw new ConflictException(error.message);
			throw error;
		}
	}
}
