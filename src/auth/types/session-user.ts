import { Request as ExpressRequest } from "express";

export interface SessionUser {
	sub: number;
	sessionId: string;
	expiresAt: Date;
	absoluteExpiresAt: Date;
}

export interface AuthenticatedRequest extends ExpressRequest {
	user: SessionUser;
}
