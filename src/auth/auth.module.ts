import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthController } from "./auth.controller";
import { AuthGuard } from "./auth.guard";
import { RequestProtection } from "./request-protection";
import { SessionLifecycle } from "./session-lifecycle";
import { WorkspaceEnrollment } from "./workspace-enrollment";

@Module({
	// APP_GUARD protects every controller unless route explicitly uses @Public.
	providers: [
		SessionLifecycle,
		RequestProtection,
		WorkspaceEnrollment,
		{ provide: APP_GUARD, useClass: AuthGuard },
	],
	controllers: [AuthController],
})
export class AuthModule {}
