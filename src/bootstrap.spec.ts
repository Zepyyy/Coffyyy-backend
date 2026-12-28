import { gzipSync } from "node:zlib";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { AuthController } from "./auth/auth.controller";
import { acceptLargeSnapshots, SNAPSHOT_LIMIT } from "./bootstrap";
import { SnapshotDocument } from "./workspace/snapshot";
import { WorkspaceController } from "./workspace/workspace.controller";
import { WorkspaceService } from "./workspace/workspace.service";

const snapshot = {
	schemaVersion: 4,
	beans: [],
	machines: [],
	recipes: [],
	brews: Array.from({ length: 600 }, (_, index) => ({
		localId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
		method: "espresso",
		beanWeight: 18,
		brewWeight: 36,
		grindSize: 12,
		overallRating: 4,
		tasteScore: 1,
		strengthScore: 0,
		extractionTime: "28",
		flow: "steady",
		notes: "Bright, a little sour. Grind one step finer next time.",
		date: "2026-07-31T00:00:00.000Z",
	})),
};

describe("acceptLargeSnapshots", () => {
	let app: NestExpressApplication;
	const putSnapshot = jest.fn((_owner: number, body: unknown) => {
		new SnapshotDocument().validate(body);
		return { version: 1 };
	});

	beforeAll(async () => {
		const module = await Test.createTestingModule({
			controllers: [WorkspaceController, AuthController],
			providers: [{ provide: WorkspaceService, useValue: { putSnapshot } }],
		})
			.useMocker(() => ({}))
			.compile();
		app = module.createNestApplication<NestExpressApplication>({
			logger: false,
		});
		app.setGlobalPrefix("api");
		app.use((req: { user?: object }, _res: unknown, next: () => void) => {
			req.user = { sub: 7 };
			next();
		});
		acceptLargeSnapshots(app);
		await app.init();
	});
	afterAll(() => app.close());

	const put = () =>
		request(app.getHttpServer()).put("/api/workspace/snapshot").type("json");

	it("accepts a 600-brew snapshot, plain or gzipped", async () => {
		const body = JSON.stringify(snapshot);
		expect(body.length).toBeGreaterThan(150_000);
		await put().send(body).expect(200, { version: 1 });
		const gzipped = put().set("Content-Encoding", "gzip");
		gzipped.write(gzipSync(body));
		await gzipped.expect(200, { version: 1 });
		expect(putSnapshot).toHaveBeenLastCalledWith(7, snapshot, undefined);
	});

	it("rejects bodies over the limit and keeps the default elsewhere", async () => {
		await put()
			.send("{}".padEnd(SNAPSHOT_LIMIT + 1))
			.expect(413);
		await request(app.getHttpServer())
			.post("/api/auth/sync/pair")
			.type("json")
			.send("{}".padEnd(102_401))
			.expect(413);
	});
});
