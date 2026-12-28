import { Controller, Get, Header } from "@nestjs/common";
import { AppService, HealthStatus } from "./app.service";
import { Public } from "./auth/public.decorator";

@Controller()
export class AppController {
	constructor(private readonly appService: AppService) {}

	@Get()
	@Header("Content-Type", "text/plain")
	getHello(): string {
		return "Hello World!";
	}

	@Public()
	@Get("health")
	getHealth(): Promise<HealthStatus> {
		return this.appService.getHealth();
	}
}
