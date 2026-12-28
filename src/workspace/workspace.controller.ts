import {
	Body,
	Controller,
	Get,
	Headers,
	HttpStatus,
	Put,
	Req,
	Res,
} from "@nestjs/common";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../auth/types/session-user";
import { SNAPSHOT_SCHEMA_VERSION } from "./snapshot.schema";
import { WorkspaceService } from "./workspace.service";

@Controller("workspace")
export class WorkspaceController {
	constructor(private readonly workspaceService: WorkspaceService) {}

	@Get("snapshot")
	async getSnapshot(
		@Req() req: AuthenticatedRequest,
		@Res({ passthrough: true }) response: Response,
	) {
		const owner = req.user.sub;
		const prefix = `snapshot-${owner}-v${SNAPSHOT_SCHEMA_VERSION}`;
		const tag = req.headers["if-none-match"];
		// Single-tag requests take the fast path. Express still handles
		// lists and wildcards against the response ETag.
		const match = tag?.match(
			/^(?:W\/)?"(snapshot-\d+-v\d+)-(0|[1-9]\d{0,9})"$/,
		);
		const cachedVersion =
			match?.[1] === prefix && Number(match[2]) <= 2147483647
				? Number(match[2])
				: undefined;
		const result = await this.workspaceService.getSnapshot(
			owner,
			cachedVersion,
		);
		response.vary("Cookie");
		response.set("Cache-Control", "private, no-cache");
		response.set("ETag", `W/"${prefix}-${result?.version ?? cachedVersion}"`);
		if (!result) response.status(HttpStatus.NOT_MODIFIED);
		return result;
	}

	@Put("snapshot")
	putSnapshot(
		@Body() body: unknown,
		@Headers("if-match") ifMatch: string | undefined,
		@Req() req: AuthenticatedRequest,
	) {
		return this.workspaceService.putSnapshot(req.user.sub, body, ifMatch);
	}
}
