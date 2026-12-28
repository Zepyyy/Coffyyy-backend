import { randomBytes } from "node:crypto";
import {
	HttpException,
	HttpStatus,
	Injectable,
	UnauthorizedException,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { randomToken, tokenHash } from "./credentials";
import { newSession, SessionLifecycle } from "./session-lifecycle";
import type { SessionUser } from "./types/session-user";

interface RateLimitEntry {
	count: number;
	resetAt: number;
}

const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const MAX_TRACKED_KEYS = 50_000;

@Injectable()
export class WorkspaceEnrollment {
	private readonly rateLimits = new Map<string, RateLimitEntry>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly sessions: SessionLifecycle,
	) {}

	async enable(clientKey: string) {
		this.checkRateLimit(`enable:${clientKey}`, 5);
		const { data, credentials } = newSession();
		const syncCode = randomToken();
		const workspace = await this.prisma.user.create({
			data: {
				username: `workspace_${randomBytes(18).toString("hex")}`,
				sessions: { create: data },
				syncCodes: { create: { codeHash: tokenHash(syncCode) } },
			},
			select: { id: true },
		});
		return { ...credentials, workspaceId: workspace.id, syncCode };
	}

	async pair(clientKey: string, code: unknown) {
		this.checkRateLimit(`pair:${clientKey}`, 10);
		if (typeof code !== "string" || !code || code.length > 200)
			throw new UnauthorizedException("Unable to pair workspace");
		const syncCode = await this.prisma.syncCode.findUnique({
			where: { codeHash: tokenHash(code) },
			select: { userId: true },
		});
		if (!syncCode) throw new UnauthorizedException("Unable to pair workspace");
		return this.sessions.create(syncCode.userId);
	}

	async rotateCode(user: SessionUser) {
		const syncCode = randomToken();
		const codeHash = tokenHash(syncCode);
		await this.prisma.syncCode.upsert({
			where: { userId: user.sub },
			create: { userId: user.sub, codeHash },
			update: { codeHash, createdAt: new Date() },
			select: { id: true },
		});
		return { syncCode };
	}

	private checkRateLimit(key: string, limit: number) {
		const now = Date.now();
		// Fixed windows expire in insertion order.
		for (const [oldKey, entry] of this.rateLimits) {
			if (entry.resetAt > now) break;
			this.rateLimits.delete(oldKey);
		}
		const current = this.rateLimits.get(key);
		if (current && current.count >= limit)
			throw new HttpException(
				"Too many attempts",
				HttpStatus.TOO_MANY_REQUESTS,
			);
		if (current) {
			current.count += 1;
			return;
		}
		// Bound memory without locking out new clients.
		if (this.rateLimits.size >= MAX_TRACKED_KEYS) {
			const [oldest] = this.rateLimits.keys();
			this.rateLimits.delete(oldest);
		}
		this.rateLimits.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
	}
}
