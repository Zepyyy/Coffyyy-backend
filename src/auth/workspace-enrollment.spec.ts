import { createHash } from "node:crypto";
import { UnauthorizedException } from "@nestjs/common";
import type { PrismaService } from "../prisma/prisma.service";
import type { SessionLifecycle } from "./session-lifecycle";
import { WorkspaceEnrollment } from "./workspace-enrollment";

const digest = (token: string) =>
	createHash("sha256").update(token).digest("hex");

describe("WorkspaceEnrollment", () => {
	const prisma = {
		user: { create: jest.fn<Promise<{ id: number }>, [{ data: object }]>() },
		syncCode: { findUnique: jest.fn() },
	};
	const sessions = { create: jest.fn() };
	let enrollment: WorkspaceEnrollment;

	beforeEach(() => {
		jest.resetAllMocks();
		enrollment = new WorkspaceEnrollment(
			prisma as unknown as PrismaService,
			sessions as unknown as SessionLifecycle,
		);
	});

	it("creates owner, session and code as one nested write", async () => {
		prisma.user.create.mockResolvedValue({ id: 7 });
		const result = await enrollment.enable("test-client");
		expect(result.workspaceId).toBe(7);
		const { data } = prisma.user.create.mock.calls[0][0];
		expect(data).not.toHaveProperty("password");
		expect(data).toMatchObject({
			syncCodes: { create: { codeHash: digest(result.syncCode) } },
			sessions: {
				create: {
					tokenHash: digest(result.sessionToken),
					csrfTokenHash: digest(result.csrfToken),
				},
			},
		});
		expect(sessions.create).not.toHaveBeenCalled();
	});

	it("creates a session for the looked-up owner without enrolling another", async () => {
		prisma.syncCode.findUnique.mockResolvedValue({ userId: 7 });
		await enrollment.pair("test-client", "saved-code");
		expect(prisma.syncCode.findUnique).toHaveBeenCalledWith({
			where: { codeHash: digest("saved-code") },
			select: { userId: true },
		});
		expect(sessions.create).toHaveBeenCalledWith(7);
		expect(prisma.user.create).not.toHaveBeenCalled();
	});

	it.each([null, 1, {}, ["code"], "", "a".repeat(201)])(
		"rejects a malformed code without querying the DB (%j)",
		async (code) => {
			await expect(enrollment.pair("test-client", code)).rejects.toBeInstanceOf(
				UnauthorizedException,
			);
			expect(prisma.syncCode.findUnique).not.toHaveBeenCalled();
		},
	);

	it("rejects unknown pairing codes", async () => {
		prisma.syncCode.findUnique.mockResolvedValue(null);
		await expect(
			enrollment.pair("test-client", "invalid"),
		).rejects.toBeInstanceOf(UnauthorizedException);
		expect(sessions.create).not.toHaveBeenCalled();
	});

	it("retains live limits while expired client windows are removed", async () => {
		jest.useFakeTimers();
		try {
			const attempt = (client: string) => enrollment.pair(client, "unknown");
			await expect(attempt("first")).rejects.toBeInstanceOf(
				UnauthorizedException,
			);
			jest.advanceTimersByTime(60_000);
			for (let i = 0; i < 10; i++)
				await expect(attempt("second")).rejects.toBeInstanceOf(
					UnauthorizedException,
				);
			jest.advanceTimersByTime(9 * 60_000);
			await expect(attempt("second")).rejects.toMatchObject({ status: 429 });
			expect(enrollment["rateLimits"].size).toBe(1);
			await expect(attempt("first")).rejects.toBeInstanceOf(
				UnauthorizedException,
			);
			jest.advanceTimersByTime(60_000);
			await expect(attempt("second")).rejects.toBeInstanceOf(
				UnauthorizedException,
			);
		} finally {
			jest.useRealTimers();
		}
	});
});
