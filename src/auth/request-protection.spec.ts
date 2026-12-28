import { createHash } from "node:crypto";
import {
	ForbiddenException,
	ServiceUnavailableException,
	UnauthorizedException,
} from "@nestjs/common";
import { RequestProtection } from "./request-protection";
import type { SessionLifecycle } from "./session-lifecycle";

describe("RequestProtection", () => {
	const validate = jest.fn();
	const protection = new RequestProtection({
		validate,
	} as unknown as SessionLifecycle);

	beforeEach(() => validate.mockReset());

	it("requires the same token in the header, cookie and persisted digest", () => {
		const cookie = "coffyyy_csrf=one";
		const digest = createHash("sha256").update("one").digest("hex");
		expect(() =>
			protection.assertMutation(cookie, "one", digest),
		).not.toThrow();
		for (const bad of ["one", "0".repeat(64)])
			expect(() => protection.assertMutation(cookie, "one", bad)).toThrow(
				ForbiddenException,
			);
		expect(() => protection.assertMutation(cookie, "two", digest)).toThrow(
			ForbiddenException,
		);
		expect(() => protection.assertPublic(undefined, undefined)).toThrow(
			ForbiddenException,
		);
	});

	it("returns the same CSRF token for overlapping refreshes", async () => {
		validate.mockResolvedValue({ absoluteExpiresAt: new Date() });
		const refresh = () => protection.refreshCsrf("coffyyy_session=token");
		const [a, b] = await Promise.all([refresh(), refresh()]);
		expect(a.csrfToken).toMatch(/^[a-zA-Z0-9_-]{43}$/);
		expect(b.csrfToken).toBe(a.csrfToken);
		expect(validate).toHaveBeenCalledWith("token", a.csrfToken);
		// Renewing it here could undo a pairing made in another tab.
		expect(a).not.toHaveProperty("sessionToken");
		const other = await protection.refreshCsrf("coffyyy_session=other");
		expect(other.csrfToken).not.toBe(a.csrfToken);
	});

	it("treats a malformed session cookie as absent", async () => {
		const result = await protection.refreshCsrf("coffyyy_session=%");
		expect(result.csrfToken).toHaveLength(43);
		expect(validate).not.toHaveBeenCalled();
	});

	it("bootstraps after expiry but propagates a service outage", async () => {
		validate
			.mockRejectedValueOnce(new UnauthorizedException())
			.mockRejectedValueOnce(new ServiceUnavailableException());
		const expired = await protection.refreshCsrf("coffyyy_session=expired");
		expect(expired.csrfToken).toHaveLength(43);
		await expect(
			protection.refreshCsrf("coffyyy_session=live"),
		).rejects.toBeInstanceOf(ServiceUnavailableException);
	});
});
