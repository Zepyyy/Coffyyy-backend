import {
	CanActivate,
	ExecutionContext,
	Injectable,
	UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { getCookie, SESSION_COOKIE } from "./cookies";
import { IS_PUBLIC_KEY } from "./public.decorator";
import { RequestProtection } from "./request-protection";
import { SessionLifecycle } from "./session-lifecycle";
import type { AuthenticatedRequest } from "./types/session-user";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

@Injectable()
export class AuthGuard implements CanActivate {
	constructor(
		private readonly protection: RequestProtection,
		private readonly sessions: SessionLifecycle,
		private readonly reflector: Reflector,
	) {}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		// Only explicit @Public routes bypass session authentication.
		const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
			context.getHandler(),
			context.getClass(),
		]);
		if (isPublic) return true;

		const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
		const sessionToken = getCookie(request.headers.cookie, SESSION_COOKIE);
		if (!sessionToken) throw new UnauthorizedException("Session required");

		const { csrfTokenHash, ...user } =
			await this.sessions.validate(sessionToken);
		if (MUTATING_METHODS.has(request.method)) {
			// Cookies authenticate; header token blocks cross-site mutations.
			this.protection.assertMutation(
				request.headers.cookie,
				request.headers["x-csrf-token"],
				csrfTokenHash,
			);
		}
		// Session sub becomes sole owner source for every protected controller.
		request.user = user;
		return true;
	}
}
