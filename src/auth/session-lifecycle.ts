import {
	Injectable,
	Logger,
	type OnApplicationBootstrap,
	type OnModuleDestroy,
	ServiceUnavailableException,
	UnauthorizedException,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { randomToken, sessionCsrfToken, tokenHash } from "./credentials";
import type { SessionUser } from "./types/session-user";

export const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
const PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const SESSION_ABSOLUTE_MS = 90 * 24 * 60 * 60 * 1000;

type ValidatedSession = SessionUser & { csrfTokenHash: string };

export function newSession(now = new Date()) {
	const sessionToken = randomToken();
	const csrfToken = sessionCsrfToken(sessionToken);
	const expiresAt = new Date(now.getTime() + SESSION_IDLE_MS);
	const absoluteExpiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_MS);
	return {
		credentials: { sessionToken, csrfToken, expiresAt, absoluteExpiresAt },
		data: {
			tokenHash: tokenHash(sessionToken),
			csrfTokenHash: tokenHash(csrfToken),
			expiresAt,
			absoluteExpiresAt,
		},
	};
}

@Injectable()
export class SessionLifecycle
	implements OnApplicationBootstrap, OnModuleDestroy
{
	private purgeTimer?: NodeJS.Timeout;

	constructor(private readonly prisma: PrismaService) {}

	onApplicationBootstrap() {
		void this.purgeExpired();
		this.purgeTimer = setInterval(
			() => void this.purgeExpired(),
			PURGE_INTERVAL_MS,
		).unref();
	}

	onModuleDestroy() {
		clearInterval(this.purgeTimer);
	}

	// Idle expiry never exceeds the absolute deadline, so it covers both.
	async purgeExpired() {
		try {
			await this.prisma.$executeRaw`
				DELETE FROM "Session"
				WHERE "expiresAt" < (statement_timestamp() AT TIME ZONE 'UTC')
			`;
		} catch {
			new Logger(SessionLifecycle.name).warn("Expired session purge failed");
		}
	}

	async create(userId: number) {
		const { data, credentials } = newSession();
		await this.prisma.session.create({
			data: { ...data, userId },
			select: { id: true },
		});
		return { ...credentials, workspaceId: userId };
	}

	async validate(
		token: string,
		refreshCsrf?: string,
	): Promise<ValidatedSession> {
		const digest = tokenHash(token);
		const csrfDigest = refreshCsrf ? tokenHash(refreshCsrf) : null;
		// Prisma stores UTC timestamps without a timezone. The predicate is
		// rechecked after row-lock waits, including concurrent revocation.
		const [session] = await this.prisma.$queryRaw<ValidatedSession[]>`
			UPDATE "Session"
			SET "lastSeenAt" = GREATEST("lastSeenAt", statement_timestamp() AT TIME ZONE 'UTC'),
			    "expiresAt" = LEAST("absoluteExpiresAt", GREATEST("expiresAt",
			        (statement_timestamp() AT TIME ZONE 'UTC') + ${SESSION_IDLE_MS} * INTERVAL '1 millisecond')),
			    "csrfTokenHash" = COALESCE(${csrfDigest}::text, "csrfTokenHash")
			WHERE "tokenHash" = ${digest}
			  AND "revokedAt" IS NULL
			  AND "expiresAt" > (statement_timestamp() AT TIME ZONE 'UTC')
			  AND "absoluteExpiresAt" > (statement_timestamp() AT TIME ZONE 'UTC')
			RETURNING "userId" AS sub, "id" AS "sessionId",
			          "expiresAt", "absoluteExpiresAt", "csrfTokenHash"
		`.catch(() => {
			throw new ServiceUnavailableException("Session service unavailable");
		});
		if (!session) throw new UnauthorizedException("Session required");
		return session;
	}

	async logout(user: SessionUser) {
		await this.prisma.$executeRaw`
			UPDATE "Session" SET "revokedAt" = (statement_timestamp() AT TIME ZONE 'UTC')
			WHERE "id" = ${user.sessionId} AND "userId" = ${user.sub} AND "revokedAt" IS NULL
		`;
	}

	async revokeAll(user: SessionUser) {
		await this.prisma.$executeRaw`
			UPDATE "Session" SET "revokedAt" = (statement_timestamp() AT TIME ZONE 'UTC')
			WHERE "userId" = ${user.sub} AND "revokedAt" IS NULL
		`;
	}
}
