import { type INestApplication, Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { SwaggerModule } from "@nestjs/swagger";
import compression from "compression";
import { type Express, json } from "express";
import { apiDocument } from "./workspace/openapi";

export const SNAPSHOT_LIMIT = 5 * 1024 * 1024;
const SNAPSHOT_ROUTE = "/api/workspace/snapshot";

// Snapshots outgrow Express's 100 KiB default. Other routes keep it.
export function acceptLargeSnapshots(app: INestApplication) {
	const http = app.getHttpAdapter().getInstance() as Express;
	http.put(SNAPSHOT_ROUTE, json({ limit: SNAPSHOT_LIMIT }));
}

export function configureApp(app: NestExpressApplication) {
	app.set("trust proxy", 1);
	app.setGlobalPrefix("api");
	app.enableCors({
		origin: ["https://coffyyy.quentinstubecki.fr"],
		methods: ["GET", "POST", "PUT", "OPTIONS"],
		credentials: true,
		allowedHeaders: [
			"Content-Type",
			"X-CSRF-Token",
			"If-Match",
			"If-None-Match",
			"Content-Encoding",
		],
		exposedHeaders: ["ETag"],
		maxAge: 600,
	});

	const http = app.getHttpAdapter().getInstance();
	http.use((_request, response, next) => {
		response.set("Cache-Control", "no-store");
		next();
	});
	if (process.env.LOG_TIMINGS === "true") {
		http.use((request, response, next) => {
			const start = performance.now();
			response.once("finish", () => {
				Logger.log(
					{
						method: request.method,
						route: (request.route as { path: string } | undefined)?.path,
						status: response.statusCode,
						requestBytes: request.get("content-length"),
						durationMs: Math.round(performance.now() - start),
					},
					"HTTP",
				);
			});
			next();
		});
	}

	acceptLargeSnapshots(app);
	http.use(SNAPSHOT_ROUTE, compression());

	SwaggerModule.setup("api/docs", app, apiDocument, {
		jsonDocumentUrl: "/api-json",
		yamlDocumentUrl: "/api-yaml",
		swaggerOptions: {
			requestInterceptor: (request: {
				headers?: Record<string, string>;
				credentials?: string;
			}) => {
				// Swagger serializes this callback for execution in the browser.
				const token = document.cookie
					.split(";")
					.map((part) => part.trim())
					.find((part) => part.startsWith("coffyyy_csrf="))
					?.slice("coffyyy_csrf=".length);
				if (token) {
					request.headers = { ...request.headers, "X-CSRF-Token": token };
				}
				request.credentials = "include";
				return request;
			},
		},
	});
}
