import type { INestApplication } from "@nestjs/common";
import { type Express, json } from "express";

export const SNAPSHOT_LIMIT = 5 * 1024 * 1024;

// Snapshots outgrow Express's 100 KiB default. Other routes keep it.
export function acceptLargeSnapshots(app: INestApplication) {
	const http = app.getHttpAdapter().getInstance() as Express;
	http.put("/api/workspace/snapshot", json({ limit: SNAPSHOT_LIMIT }));
}
