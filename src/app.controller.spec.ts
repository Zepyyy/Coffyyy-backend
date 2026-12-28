import { Test } from "@nestjs/testing";
import { AppController } from "./app.controller";
import { AppService } from "./app.service";
import { PrismaService } from "./prisma/prisma.service";

describe("AppController", () => {
	const query = jest.fn();
	let controller: AppController;

	beforeAll(async () => {
		const app = await Test.createTestingModule({
			controllers: [AppController],
			providers: [
				AppService,
				{ provide: PrismaService, useValue: { $queryRaw: query } },
			],
		}).compile();
		controller = app.get(AppController);
	});

	it("reports database connectivity", async () => {
		query.mockResolvedValueOnce([{ result: 1 }]);
		await expect(controller.getHealth()).resolves.toMatchObject({
			status: "healthy",
			checks: { database: { status: "up" } },
		});
		expect(query).toHaveBeenCalledTimes(1);
	});

	it("keeps database errors out of the public health response", async () => {
		query.mockRejectedValueOnce(new Error("sensitive connection details"));
		const health = await controller.getHealth();
		expect(health.status).toBe("unhealthy");
		expect(health.checks.database).toEqual({ status: "down" });
	});
});
