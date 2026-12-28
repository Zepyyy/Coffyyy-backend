import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import spec from "../docs/openapi.json";
import { AppModule } from "../src/app.module";
import { configureApp, SNAPSHOT_LIMIT } from "../src/bootstrap";
import { PrismaService } from "../src/prisma/prisma.service";

describe("HTTP configuration", () => {
	let app: NestExpressApplication;
	const query = jest.fn();

	beforeAll(async () => {
		const fixture = await Test.createTestingModule({ imports: [AppModule] })
			.overrideProvider(PrismaService)
			.useValue({ $queryRaw: query })
			.compile();
		app = fixture.createNestApplication<NestExpressApplication>();
		configureApp(app);
		await app.init();
	});
	afterAll(() => app.close());

	it("keeps Swagger separate from the protected API root", async () => {
		const http = request(app.getHttpServer());
		await http.get("/api/docs").expect(200).expect("Content-Type", /html/);
		await http.get("/api-json").expect(200, spec);
		await http.get("/api").expect(401);
		query.mockResolvedValueOnce([
			{
				sub: 1,
				sessionId: "session",
				csrfTokenHash: "digest",
				expiresAt: new Date(Date.now() + 10000),
			},
		]);
		await http
			.get("/api")
			.set("Cookie", "coffyyy_session=test")
			.expect("Content-Type", /text\/plain/)
			.expect(200, "Hello World!");
	});

	it("distinguishes a session database outage from an expired session", async () => {
		query.mockRejectedValueOnce(new Error("db offline"));
		await request(app.getHttpServer())
			.get("/api/auth/sync/session")
			.set("Cookie", "coffyyy_session=test")
			.expect(503);
	});

	it("ignores malformed cookies during public bootstrap and prevents caching", async () => {
		await request(app.getHttpServer())
			.get("/api/auth/sync/csrf")
			.set("Cookie", "coffyyy_session=%")
			.expect(200)
			.expect("Cache-Control", "no-store")
			.expect("Set-Cookie", /coffyyy_csrf=/);
	});

	it("caches preflight for the approved origin only", async () => {
		const preflight = (origin: string) =>
			request(app.getHttpServer())
				.options("/api/workspace/snapshot")
				.set("Origin", origin)
				.set("Access-Control-Request-Method", "PUT");
		const client = "https://coffyyy.quentinstubecki.fr";
		await preflight(client)
			.expect(204)
			.expect("Access-Control-Allow-Origin", client)
			.expect("Access-Control-Max-Age", "600")
			.expect("Access-Control-Allow-Headers", /If-None-Match/);
		const other = await preflight("https://example.org");
		expect(other.headers["access-control-allow-origin"]).toBeUndefined();
	});

	it("allows up to 5 MiB only on snapshot PUT, even before authentication", async () => {
		const send = (size: number) =>
			request(app.getHttpServer())
				.put("/api/workspace/snapshot")
				.type("json")
				.send("{}".padEnd(size));
		await send(SNAPSHOT_LIMIT).expect(401);
		await send(SNAPSHOT_LIMIT + 1).expect(413);
		await request(app.getHttpServer())
			.post("/api/auth/sync/pair")
			.type("json")
			.send("{}".padEnd(102401))
			.expect(413);
	});
});
