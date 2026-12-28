import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { Test } from "@nestjs/testing";
import spec from "../../docs/openapi.json";
import { AppController } from "../app.controller";
import { AuthController } from "../auth/auth.controller";
import { apiDocument } from "./openapi";
import { WorkspaceController } from "./workspace.controller";

describe("docs/openapi.json", () => {
	it("matches the runtime snapshot schemas (run bun run openapi to update)", () => {
		expect(apiDocument()).toEqual(spec);
	});

	it("documents every controller route and success status", async () => {
		const module = await Test.createTestingModule({
			controllers: [AppController, AuthController, WorkspaceController],
		})
			.useMocker(() => ({}))
			.compile();
		const app = module.createNestApplication();
		try {
			const routes = SwaggerModule.createDocument(
				app,
				new DocumentBuilder().build(),
				{ operationIdFactory: (_controller, method) => method },
			).paths;
			expect(Object.keys(routes).sort()).toEqual(
				Object.keys(spec.paths).sort(),
			);
			for (const [path, methods] of Object.entries(apiDocument().paths)) {
				expect(Object.keys(routes[path]).sort()).toEqual(
					Object.keys(methods).sort(),
				);
				for (const verb of ["get", "post", "put"] as const) {
					const operation = methods[verb];
					if (!operation) continue;
					const actual = routes[path][verb];
					expect(actual?.operationId).toBe(operation.operationId);
					const statuses = Object.keys(operation.responses).filter((code) =>
						code.startsWith("2"),
					);
					expect(Object.keys(actual?.responses ?? {})).toEqual(statuses);
				}
			}
		} finally {
			await app.close();
		}
	});
});
