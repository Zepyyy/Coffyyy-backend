import {
	Body,
	Controller,
	Get,
	HttpCode,
	HttpStatus,
	Post,
	Req,
	Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { clearSessionCookies, setSessionCookies } from "./cookies";
import { SyncRequestDto } from "./dto/sync-request.dto";
import { Public } from "./public.decorator";
import { RequestProtection } from "./request-protection";
import { SessionLifecycle } from "./session-lifecycle";
import type { AuthenticatedRequest } from "./types/session-user";
import { WorkspaceEnrollment } from "./workspace-enrollment";

// Route contract: public CSRF/bootstrap and pairing; session required for state and mutations.
// No username/password login or signup routes exist by design.
@Controller("auth")
export class AuthController {
	constructor(
		private readonly protection: RequestProtection,
		private readonly sessions: SessionLifecycle,
		private readonly enrollment: WorkspaceEnrollment,
	) {}

	// Bootstrap public token, or refresh the token for an existing session.
	@Public()
	@Get("sync/csrf")
	async getCsrf(
		@Req() request: Request,
		@Res({ passthrough: true }) response: Response,
	) {
		const credentials = await this.protection.refreshCsrf(
			request.headers.cookie,
		);
		setSessionCookies(response, credentials);
		return { csrfRequired: true, csrfToken: credentials.csrfToken };
	}

	// Enable creates internal owner, session cookie, and one copyable sync code.
	@Public()
	@Post("sync/enable")
	async enableSync(
		@Req() request: Request,
		@Res({ passthrough: true }) response: Response,
	) {
		this.protection.assertPublic(
			request.headers.cookie,
			request.headers["x-csrf-token"],
		);
		const session = await this.enrollment.enable(this.clientKey(request));
		setSessionCookies(response, session);
		return {
			workspaceId: session.workspaceId,
			syncCode: session.syncCode,
			csrfToken: session.csrfToken,
		};
	}

	// Pair accepts the reusable code in any browser; code remains server-side hashed.
	@Public()
	@Post("sync/pair")
	async pair(
		@Body() body: SyncRequestDto,
		@Req() request: Request,
		@Res({ passthrough: true }) response: Response,
	) {
		this.protection.assertPublic(
			request.headers.cookie,
			request.headers["x-csrf-token"],
		);
		const session = await this.enrollment.pair(
			this.clientKey(request),
			body?.code,
		);
		setSessionCookies(response, session);
		return {
			connected: true,
			workspaceId: session.workspaceId,
			expiresAt: session.expiresAt,
			csrfToken: session.csrfToken,
		};
	}

	@Get("sync/session")
	getSession(@Req() request: AuthenticatedRequest) {
		const { sub, expiresAt, absoluteExpiresAt } = request.user;
		return {
			authenticated: true,
			workspaceId: sub,
			expiresAt,
			absoluteExpiresAt,
		};
	}

	// Logout revokes only current session; revoke endpoint below handles all sessions.
	@HttpCode(HttpStatus.NO_CONTENT)
	@Post("sync/logout")
	async logout(
		@Req() request: AuthenticatedRequest,
		@Res({ passthrough: true }) response: Response,
	) {
		await this.sessions.logout(request.user);
		clearSessionCookies(response);
	}

	// Rotation invalidates previous code through the per-workspace unique row.
	@Post("sync/code/rotate")
	rotateCode(@Req() request: AuthenticatedRequest) {
		return this.enrollment.rotateCode(request.user);
	}

	@HttpCode(HttpStatus.NO_CONTENT)
	@Post("sync/sessions/revoke")
	async revokeSessions(
		@Req() request: AuthenticatedRequest,
		@Res({ passthrough: true }) response: Response,
	) {
		await this.sessions.revokeAll(request.user);
		clearSessionCookies(response);
	}

	private clientKey(request: Request) {
		return request.ip || request.socket.remoteAddress || "unknown";
	}
}
