import { timingSafeEqual } from "node:crypto";
import {
	ForbiddenException,
	Injectable,
	UnauthorizedException,
} from "@nestjs/common";
import { CSRF_COOKIE, getCookie, SESSION_COOKIE } from "./cookies";
import { randomToken, sessionCsrfToken, tokenHash } from "./credentials";
import { SESSION_IDLE_MS, SessionLifecycle } from "./session-lifecycle";

@Injectable()
export class RequestProtection {
	constructor(private readonly sessions: SessionLifecycle) {}

	async refreshCsrf(cookieHeader: string | undefined) {
		const sessionToken = getCookie(cookieHeader, SESSION_COOKIE);
		if (sessionToken) {
			const csrfToken = sessionCsrfToken(sessionToken);
			try {
				const { absoluteExpiresAt } = await this.sessions.validate(
					sessionToken,
					csrfToken,
				);
				return { csrfToken, absoluteExpiresAt };
			} catch (error) {
				if (!(error instanceof UnauthorizedException)) throw error;
			}
		}
		return {
			csrfToken: randomToken(),
			absoluteExpiresAt: new Date(Date.now() + SESSION_IDLE_MS),
		};
	}

	assertMutation(
		cookieHeader: string | undefined,
		headerValue: string | string[] | undefined,
		csrfTokenHash: string,
	) {
		const token = this.assertPublic(cookieHeader, headerValue);
		const actual = Buffer.from(tokenHash(token));
		const expected = Buffer.from(csrfTokenHash);
		if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
			throw new ForbiddenException("CSRF validation failed");
	}

	assertPublic(
		cookieHeader: string | undefined,
		headerValue: string | string[] | undefined,
	) {
		const cookieToken = getCookie(cookieHeader, CSRF_COOKIE);
		const token = Array.isArray(headerValue) ? headerValue[0] : headerValue;
		if (!token || cookieToken !== token)
			throw new ForbiddenException("CSRF validation failed");
		return token;
	}
}
