import { createDatabase, migrations, type TestDatabase } from "./database";

const PRESERVE = "20260731180000_preserve_legacy_name_reuse";
const before = (name: string) => migrations.slice(0, migrations.indexOf(name));

describe("migrations", () => {
	let database: TestDatabase;

	beforeEach(async () => {
		database = await createDatabase();
	});
	afterEach(() => database.drop());

	const names = async (table: string) =>
		(await database.db.query(`SELECT name FROM "${table}"`)).rows as object[];

	it("upgrades a database where a soft-deleted name was reused", async () => {
		const { db } = database;
		await database.migrate(before(PRESERVE));
		await db.query(
			`INSERT INTO "User"(username, password, "updatedAt") VALUES ('owner', 'hash', now())`,
		);
		for (const table of ["Bean", "Machine"])
			for (const deletedAt of ["now()", "NULL"])
				await db.query(
					`INSERT INTO "${table}"(name, "userId", "updatedAt", "deletedAt") VALUES ('Reused', 1, now(), ${deletedAt})`,
				);
		const teardown = migrations.indexOf(PRESERVE) + 2;
		await database.migrate(
			migrations.slice(migrations.indexOf(PRESERVE), teardown),
		);
		expect(await names("Bean")).toHaveLength(2);
		expect(await names("Machine")).toHaveLength(2);

		await database.migrate(migrations.slice(teardown));
		const { rows } = await db.query(`SELECT password FROM "User"`);
		expect(rows).toEqual([{ password: "hash" }]);
	});

	it("applies late to a database that already dropped the legacy tables", async () => {
		const deployed = migrations.filter(
			(name) => name !== PRESERVE && name < "20261227",
		);
		await database.migrate(deployed);
		const pending = migrations.filter((name) => !deployed.includes(name));
		expect(pending[0]).toBe(PRESERVE);
		await expect(database.migrate(pending)).resolves.toBeUndefined();
	});

	it("denies browser roles access to workspaces and backups", async () => {
		// Supabase grants new tables to these roles by default.
		await database.db.query(
			"ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO anon, authenticated",
		);
		await database.migrate(migrations);
		for (const role of ["anon", "authenticated"]) {
			await database.db.query(`SET ROLE ${role}`);
			for (const table of ["User", "SnapshotBackup"])
				await expect(
					database.db.query(`SELECT * FROM "${table}"`),
				).rejects.toThrow(/permission denied/);
			await database.db.query("RESET ROLE");
		}
	});
});
