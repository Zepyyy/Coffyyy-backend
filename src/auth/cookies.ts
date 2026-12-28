import type { Response } from "express";

export const SESSION_COOKIE = "coffyyy_session";
export const CSRF_COOKIE = "coffyyy_csrf";

type SameSite = "lax" | "strict" | "none";

function cookieOptions(maxAgeSeconds: number, httpOnly: boolean): string {
	// Cross-origin production frontend needs Secure + SameSite=None; local dev stays usable.
	const secure = process.env.NODE_ENV !== "development";
	const configuredSameSite = process.env.COOKIE_SAME_SITE?.toLowerCase();
	const sameSite: SameSite =
		configuredSameSite === "strict" ||
		configuredSameSite === "lax" ||
		configuredSameSite === "none"
			? configuredSameSite
			: secure
				? "none"
				: "lax";

	return [
		"Path=/",
		`Max-Age=${maxAgeSeconds}`,
		`SameSite=${sameSite[0].toUpperCase()}${sameSite.slice(1)}`,
		secure ? "Secure" : "",
		httpOnly ? "HttpOnly" : "",
	]
		.filter(Boolean)
		.join("; ");
}

// The server enforces idle expiry, so cookies last until the absolute deadline.
// Set the session cookie only on enable and pair: renewing it on other responses
// lets a late one switch the browser back to a previous workspace.
export function setSessionCookies(
	response: Response,
	{
		sessionToken,
		csrfToken,
		absoluteExpiresAt,
	}: {
		sessionToken?: string;
		csrfToken: string;
		absoluteExpiresAt: Date;
	},
) {
	const seconds = Math.max(
		0,
		Math.ceil((absoluteExpiresAt.getTime() - Date.now()) / 1000),
	);
	const cookies: string[] = [];
	if (sessionToken)
		cookies.push(
			`${SESSION_COOKIE}=${encodeURIComponent(sessionToken)}; ${cookieOptions(seconds, true)}`,
		);
	cookies.push(
		`${CSRF_COOKIE}=${encodeURIComponent(csrfToken)}; ${cookieOptions(seconds, false)}`,
	);
	response.setHeader("Set-Cookie", cookies);
}

export function clearSessionCookies(response: Response) {
	response.setHeader("Set-Cookie", [
		`${SESSION_COOKIE}=; ${cookieOptions(0, true)}`,
		`${CSRF_COOKIE}=; ${cookieOptions(0, false)}`,
	]);
}

export function getCookie(
	requestCookieHeader: string | undefined,
	name: string,
): string | undefined {
	for (const part of requestCookieHeader?.split(";") ?? []) {
		const separator = part.indexOf("=");
		if (separator < 0) continue;
		if (part.slice(0, separator).trim() !== name) continue;
		try {
			return decodeURIComponent(part.slice(separator + 1).trim());
		} catch {
			return undefined;
		}
	}
	return undefined;
}
