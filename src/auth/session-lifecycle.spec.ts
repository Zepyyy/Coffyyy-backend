import { createHash } from "node:crypto";
import {
	ServiceUnavailableException,
	UnauthorizedException,
} from "@nestjs/common";
import type { PrismaService } from "../prisma/prisma.service";
import { SessionLifecycle } from "./session-lifecycle";

const digest = (token: string) =>
	createHash("sha256").update(token).digest("hex");

describe("SessionLifecycle", () => {
	const prisma = { session: { create: jest.fn() }, $queryRaw: jest.fn() };
	const sessions = new SessionLifecycle(prisma as unknown as PrismaService);

	beforeEach(() => jest.clearAllMocks());

	it("stores only independent digests with idle and absolute deadlines", async () => {
		const result = await sessions.create(7);
		expect(result.workspaceId).toBe(7);
		expect(result.sessionToken).not.toBe(result.csrfToken);
		expect(prisma.session.create).toHaveBeenCalledWith({
			data: {
				userId: 7,
				tokenHash: digest(result.sessionToken),
				csrfTokenHash: digest(result.csrfToken),
				expiresAt: result.expiresAt,
				absoluteExpiresAt: new Date(result.expiresAt.getTime() + 60 * 86400000),
			},
			select: { id: true },
		});
	});

	it("binds digests for a refresh without sending either secret to SQL", async () => {
		prisma.$queryRaw.mockResolvedValue([
			{
				sub: 7,
				sessionId: "id",
				csrfTokenHash: digest("csrf"),
			},
		]);
		await sessions.validate("session", "csrf");
		const call = prisma.$queryRaw.mock.calls[0] as unknown[];
		const values = call.slice(1);
		expect(values).toContain(digest("session"));
		expect(values).toContain(digest("csrf"));
		expect(values).not.toContain("session");
		expect(values).not.toContain("csrf");
	});

	it("survives a failed purge at startup", async () => {
		await expect(sessions.purgeExpired()).resolves.toBeUndefined();
	});

	it("distinguishes no live session from database failure", async () => {
		prisma.$queryRaw
			.mockResolvedValueOnce([])
			.mockRejectedValueOnce(new Error("offline"));
		await expect(sessions.validate("expired")).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		await expect(sessions.validate("live")).rejects.toBeInstanceOf(
			ServiceUnavailableException,
		);
	});
});
