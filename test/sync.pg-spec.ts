import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { SessionLifecycle } from "../src/auth/session-lifecycle";
import { configureApp } from "../src/bootstrap";
import { bean } from "./bean.fixture";
import { createDatabase, migrations, type TestDatabase } from "./database";

type Session = { cookie: string; csrf: string };
type Saved = { version: number; snapshot: { beans: object[] } };

describe("sync against PostgreSQL", () => {
	let database: TestDatabase;
	let app: NestExpressApplication;
	let clients = 0;
	const original = process.env.DATABASE_URL;

	beforeAll(async () => {
		database = await createDatabase();
		await database.migrate(migrations);
		process.env.DATABASE_URL = database.url;
		const fixture = await Test.createTestingModule({
			imports: [AppModule],
		}).compile();
		app = fixture.createNestApplication<NestExpressApplication>();
		configureApp(app);
		await app.listen(0, "127.0.0.1");
	});
	afterAll(async () => {
		await app?.close();
		await database?.drop();
		if (original === undefined) delete process.env.DATABASE_URL;
		else process.env.DATABASE_URL = original;
	});

	const http = () => request(app.getHttpServer());
	const session = (response: request.Response): Session => ({
		cookie: (response.headers["set-cookie"] as unknown as string[])
			.map((cookie) => cookie.split(";")[0])
			.join("; "),
		csrf: (response.body as { csrfToken: string }).csrfToken,
	});
	const post = (path: string, { cookie, csrf }: Session, body?: object) =>
		http()
			.post(`/api/auth/sync/${path}`)
			.set("Cookie", cookie)
			.set("X-CSRF-Token", csrf)
			.set("X-Forwarded-For", `198.51.100.${clients}`)
			.send(body);
	const bootstrap = async () => {
		clients += 1; // a fresh client avoids the enrollment rate limit
		return session(await http().get("/api/auth/sync/csrf").expect(200));
	};
	const enable = async () => {
		const response = await post("enable", await bootstrap()).expect(201);
		return {
			...session(response),
			...(response.body as { workspaceId: number; syncCode: string }),
		};
	};
	const read = ({ cookie }: Session) =>
		http().get("/api/workspace/snapshot").set("Cookie", cookie);
	const save = (
		{ cookie, csrf }: Session,
		version: number,
		beans: object[],
		padding = 0,
	) =>
		http()
			.put("/api/workspace/snapshot")
			.set("Cookie", cookie)
			.set("X-CSRF-Token", csrf)
			.set("If-Match", String(version))
			.type("json")
			.send(
				JSON.stringify({
					schemaVersion: 4,
					beans,
					machines: [],
					brews: [],
					recipes: [],
				}).padEnd(padding),
			);

	it("saves past the old 100 KiB limit and revalidates without a body", async () => {
		const owner = await enable();
		const saved = await save(owner, 0, [bean], 200_000).expect(200);
		expect(saved.body).toMatchObject({ version: 1 });

		const first = await read(owner)
			.expect(200)
			.expect("Cache-Control", "private, no-cache");
		expect((first.body as Saved).snapshot.beans).toEqual([bean]);
		expect(first.headers["content-encoding"]).toBeUndefined();
		const etag = first.headers.etag;
		const unchanged = await read(owner).set("If-None-Match", etag).expect(304);
		expect(unchanged.text).toBe("");

		await save(owner, 1, []).expect(200);
		const changed = await read(owner).set("If-None-Match", etag).expect(200);
		expect(changed.body).toMatchObject({ version: 2 });
	});

	it("compresses large snapshots only", async () => {
		const owner = await enable();
		const beans = Array.from({ length: 50 }, (_, i) => ({
			...bean,
			localId: `bean-${i}`,
		}));
		await save(owner, 0, beans).expect(200);
		const response = await read(owner)
			.set("Accept-Encoding", "gzip")
			.expect("Content-Encoding", "gzip")
			.expect(200);
		expect((response.body as Saved).snapshot.beans).toEqual(beans);
	});

	it("leaves the session cookie alone after pairing", async () => {
		const owner = await enable();
		const refreshed = await http()
			.get("/api/auth/sync/csrf")
			.set("Cookie", owner.cookie)
			.expect(200);
		for (const response of [refreshed, await read(owner).expect(200)])
			expect(String(response.headers["set-cookie"])).not.toContain(
				"coffyyy_session",
			);
	});

	it("rejects every request that starts after a revoke completes", async () => {
		const owner = await enable();
		const inFlight = Array.from({ length: 10 }, () => read(owner));
		const [revoked, ...reads] = await Promise.all([
			post("sessions/revoke", owner),
			...inFlight,
		]);
		expect(revoked.status).toBe(204);
		for (const { status } of reads) expect([200, 401]).toContain(status);
		await read(owner).expect(401);
		await save(owner, 0, []).expect(401);
	});

	it("does not accept another workspace's validator", async () => {
		const [first, second] = [await enable(), await enable()];
		const { headers } = await read(first).expect(200);
		await read(second).set("If-None-Match", headers.etag).expect(200);
	});

	it("lets exactly one concurrent writer win", async () => {
		const owner = await enable();
		const responses = await Promise.all(
			Array.from({ length: 8 }, (_, rating) =>
				save(owner, 0, [{ ...bean, rating }]),
			),
		);
		const winners = responses.filter(({ status }) => status === 200);
		expect(winners).toHaveLength(1);
		expect(responses.filter(({ status }) => status === 409)).toHaveLength(7);
		const stored = await read(owner).expect(200);
		expect(stored.body).toEqual(winners[0].body);
	});

	it("accepts an identical concurrent retry once", async () => {
		const owner = await enable();
		const rows = [bean, { ...bean, localId: "bean-2" }];
		const responses = await Promise.all([
			save(owner, 0, rows),
			save(owner, 0, [...rows].reverse()),
		]);
		for (const response of responses) {
			expect(response.status).toBe(200);
			expect((response.body as Saved).version).toBe(1);
		}
	});

	it("reconnects with the code until it is rotated", async () => {
		const owner = await enable();
		await save(owner, 0, [bean]).expect(200);
		const paired = await post("pair", await bootstrap(), {
			code: owner.syncCode,
		}).expect(201);
		expect(paired.body).toMatchObject({ workspaceId: owner.workspaceId });
		const other = session(paired);
		expect((await read(other).expect(200)).body).toMatchObject({ version: 1 });

		await post("code/rotate", owner).expect(201);
		await post("pair", await bootstrap(), { code: owner.syncCode }).expect(401);
		await post("pair", await bootstrap(), { code: 1234 }).expect(401);

		await post("logout", other).expect(204);
		await read(other).expect(401);
		await read(owner).expect(200);
		await post("sessions/revoke", owner).expect(204);
		await read(owner).expect(401);
	});

	it("rejects a session past either deadline without reviving it", async () => {
		for (const column of ["expiresAt", "absoluteExpiresAt"]) {
			const owner = await enable();
			await database.db.query(
				`UPDATE "Session" SET "${column}" = (now() AT TIME ZONE 'UTC') - interval '1 second' WHERE "userId" = $1`,
				[owner.workspaceId],
			);
			await read(owner).expect(401);
			await read(owner).expect(401);
		}
	});

	it("never extends a session beyond its absolute deadline", async () => {
		const owner = await enable();
		await database.db.query(
			`UPDATE "Session" SET "absoluteExpiresAt" = (now() AT TIME ZONE 'UTC') + interval '1 day' WHERE "userId" = $1`,
			[owner.workspaceId],
		);
		const response = await http()
			.get("/api/auth/sync/session")
			.set("Cookie", owner.cookie)
			.expect(200);
		const { expiresAt, absoluteExpiresAt } = response.body as Record<
			string,
			string
		>;
		expect(expiresAt).toBe(absoluteExpiresAt);
	});

	it("leaves nothing behind when enrollment fails halfway", async () => {
		const { db } = database;
		const count = async () =>
			(await db.query(`SELECT count(*) FROM "User"`)).rows as object[];
		const earlier = await count();
		await db.query(
			`ALTER TABLE "SyncCode" ADD CONSTRAINT fail CHECK (false) NOT VALID`,
		);
		try {
			await post("enable", await bootstrap()).expect(500);
		} finally {
			await db.query(`ALTER TABLE "SyncCode" DROP CONSTRAINT fail`);
		}
		expect(await count()).toEqual(earlier);
	});

	it("reads the earliest accepted v1 snapshot", async () => {
		const owner = await enable();
		await database.db.query(`UPDATE "User" SET snapshot = $1 WHERE id = $2`, [
			{
				schemaVersion: 1,
				beans: [{ localId: "bean-1" }],
				machines: [],
				brews: [],
			},
			owner.workspaceId,
		]);
		const response = await read(owner).expect(200);
		expect((response.body as Saved).snapshot).toMatchObject({
			schemaVersion: 4,
			beans: [{ localId: "bean-1", name: "" }],
		});
	});

	it("purges expired sessions only", async () => {
		const [live, expired] = [await enable(), await enable()];
		await database.db.query(
			`UPDATE "Session" SET "expiresAt" = (now() AT TIME ZONE 'UTC') - interval '1 minute' WHERE "userId" = $1`,
			[expired.workspaceId],
		);
		await app.get(SessionLifecycle).purgeExpired();
		const { rows } = await database.db.query(
			`SELECT "userId" FROM "Session" WHERE "userId" = ANY($1)`,
			[[live.workspaceId, expired.workspaceId]],
		);
		expect(rows).toEqual([{ userId: live.workspaceId }]);
		await read(live).expect(200);
	});

	describe("snapshot backups", () => {
		const beans = (count: number, rating = 0) =>
			Array.from({ length: count }, (_, i) => ({
				...bean,
				rating,
				localId: `bean-${i}`,
			}));
		const backups = async (workspaceId: number) =>
			(
				await database.db.query<{
					id: number;
					reason: string;
					rows: number;
				}>(
					`SELECT id, reason, snapshot_row_count(snapshot)::int AS rows
					 FROM "SnapshotBackup" WHERE "userId" = $1 ORDER BY id`,
					[workspaceId],
				)
			).rows;
		const kept = async (workspaceId: number) =>
			(await backups(workspaceId)).map(({ reason, rows }) => [reason, rows]);
		const age = (workspaceId: number) =>
			database.db.query(
				`UPDATE "SnapshotBackup" SET "createdAt" = "createdAt" - interval '25 hours' WHERE "userId" = $1`,
				[workspaceId],
			);

		it("keeps the journal an empty push overwrites, and restores it", async () => {
			const owner = await enable();
			await save(owner, 0, beans(3)).expect(200);
			await save(owner, 1, beans(20)).expect(200);
			await save(owner, 2, []).expect(200);
			// The first overwrite is the daily copy; the wipe is kept regardless.
			expect(await kept(owner.workspaceId)).toEqual([
				["daily", 3],
				["loss", 20],
			]);

			const script = (...args: number[]) =>
				promisify(execFile)(
					"bun",
					[
						join(__dirname, "../scripts/restore-snapshot.ts"),
						...args.map(String),
					],
					{ env: { ...process.env, DATABASE_URL: database.url } },
				);
			const { id } = (await backups(owner.workspaceId))[1];
			expect((await script(owner.workspaceId)).stdout).toContain("loss");
			const other = await enable();
			await expect(script(other.workspaceId, id)).rejects.toThrow(
				/has no backup/,
			);
			expect(await kept(other.workspaceId)).toEqual([]);

			await save(owner, 3, beans(1)).expect(200);
			await script(owner.workspaceId, id);
			const restored = (await read(owner).expect(200)).body as Saved;
			expect(restored.version).toBe(5);
			expect(restored.snapshot.beans).toEqual(beans(20));
			expect((await kept(owner.workspaceId)).pop()).toEqual(["restore", 1]);
		});

		it("keeps one routine copy a day, and wipes outlive them", async () => {
			const owner = await enable();
			let version = 0;
			const next = async (rows: object[]) => {
				await save(owner, version, rows).expect(200);
				version += 1;
			};
			await next(beans(30));
			await next(beans(10));
			expect(await kept(owner.workspaceId)).toEqual([["loss", 30]]);
			for (let day = 1; day <= 7; day++) {
				await age(owner.workspaceId);
				await next(beans(10, day));
				await next(beans(11, day));
			}
			expect(await kept(owner.workspaceId)).toEqual([
				["loss", 30],
				...Array.from({ length: 5 }, () => ["daily", 11]),
			]);
		});

		it("ignores small deletions and rejected saves", async () => {
			const owner = await enable();
			await save(owner, 0, beans(4)).expect(200);
			await save(owner, 1, beans(4, 1)).expect(200);
			await save(owner, 2, beans(2)).expect(200);
			await save(owner, 0, []).expect(409);
			expect(await kept(owner.workspaceId)).toEqual([["daily", 4]]);
		});
	});
});
