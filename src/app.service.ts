import { Injectable } from "@nestjs/common";
import { PrismaService } from "./prisma/prisma.service";

export interface HealthStatus {
	status: "healthy" | "unhealthy";
	timestamp: string;
	version: string;
	checks: {
		database: {
			status: "up" | "down";
		};
	};
}

@Injectable()
export class AppService {
	constructor(private readonly prisma: PrismaService) {}

	async getHealth(): Promise<HealthStatus> {
		const dbCheck = await this.checkDatabase();
		const isHealthy = dbCheck.status === "up";

		return {
			status: isHealthy ? "healthy" : "unhealthy",
			timestamp: new Date().toISOString(),
			version: "0.2.0",
			checks: {
				database: dbCheck,
			},
		};
	}

	private async checkDatabase(): Promise<HealthStatus["checks"]["database"]> {
		try {
			await this.prisma.$queryRaw`SELECT 1`;
			return { status: "up" };
		} catch {
			return { status: "down" };
		}
	}
}
