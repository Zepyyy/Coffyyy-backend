import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { PrismaClient } from "../generated/prisma/client";

@Injectable()
export class PrismaService
	extends PrismaClient<{
		adapter: PrismaPg;
		log: { emit: "event"; level: "query" }[];
	}>
	implements OnModuleDestroy
{
	constructor() {
		const pool = new Pool({
			connectionString: process.env.DATABASE_URL,
			// Long enough for a sleeping database to wake.
			connectionTimeoutMillis: 15000,
			// Client side: poolers reject statement_timeout as a startup parameter.
			query_timeout: 15000,
		});
		const timings = process.env.LOG_TIMINGS === "true";
		super({
			adapter: new PrismaPg(pool, { disposeExternalPool: true }),
			log: timings ? [{ emit: "event", level: "query" }] : [],
		});
		if (timings) {
			this.$on("query", ({ duration }) => {
				Logger.log(
					{
						durationMs: duration,
						waiting: pool.waitingCount,
						idle: pool.idleCount,
					},
					"PostgreSQL",
				);
			});
		}
	}

	async onModuleDestroy() {
		await this.$disconnect();
	}
}
