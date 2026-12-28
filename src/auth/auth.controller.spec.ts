import { ForbiddenException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { Request, Response } from "express";
import { AuthController } from "./auth.controller";
import { RequestProtection } from "./request-protection";
import { SessionLifecycle } from "./session-lifecycle";
import { WorkspaceEnrollment } from "./workspace-enrollment";

describe("AuthController", () => {
	let controller: AuthController;
	const enable = jest.fn();
	const setHeader = jest.fn<void, [string, string[]]>();
	const response = { setHeader } as unknown as Response;
	const request = {
		ip: "127.0.0.1",
		headers: { cookie: "coffyyy_csrf=one", "x-csrf-token": "one" },
	} as unknown as Request;

	beforeEach(async () => {
		jest.clearAllMocks();
		const module = await Test.createTestingModule({
			controllers: [AuthController],
			providers: [
				RequestProtection,
				{ provide: SessionLifecycle, useValue: {} },
				{ provide: WorkspaceEnrollment, useValue: { enable } },
			],
		}).compile();
		controller = module.get(AuthController);
	});

	it("rejects a mismatched bootstrap token before creating an owner", async () => {
		await expect(
			controller.enableSync(
				{
					...request,
					headers: { ...request.headers, "x-csrf-token": "two" },
				} as unknown as Request,
				response,
			),
		).rejects.toBeInstanceOf(ForbiddenException);
		expect(enable).not.toHaveBeenCalled();
		expect(setHeader).not.toHaveBeenCalled();
	});

	it("returns the code once and only stores the two session credentials in cookies", async () => {
		enable.mockResolvedValue({
			workspaceId: 7,
			syncCode: "reconnect",
			sessionToken: "private",
			csrfToken: "public",
			expiresAt: new Date(Date.now() + 60_000),
			absoluteExpiresAt: new Date(Date.now() + 90 * 86400_000),
		});
		expect(await controller.enableSync(request, response)).toEqual({
			workspaceId: 7,
			syncCode: "reconnect",
			csrfToken: "public",
		});
		expect(enable).toHaveBeenCalledWith("127.0.0.1");
		const cookies = setHeader.mock.calls[0][1];
		expect(cookies).toHaveLength(2);
		expect(cookies[0]).toMatch(
			/^coffyyy_session=private; .*Max-Age=7776000; .*HttpOnly/,
		);
		expect(cookies[1]).toMatch(/^coffyyy_csrf=public; /);
		expect(cookies[1]).not.toContain("HttpOnly");
		expect(cookies.join(" ")).not.toContain("reconnect");
	});
});
