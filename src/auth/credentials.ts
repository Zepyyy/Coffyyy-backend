import { createHash, createHmac, randomBytes } from "node:crypto";

export function randomToken() {
	return randomBytes(32).toString("base64url");
}

export function tokenHash(token: string) {
	return createHash("sha256").update(token).digest("hex");
}

// Concurrent refreshes must agree even if the responses arrive out of order.
export function sessionCsrfToken(sessionToken: string) {
	return createHmac("sha256", sessionToken)
		.update("coffyyy:csrf:v1")
		.digest("base64url");
}
