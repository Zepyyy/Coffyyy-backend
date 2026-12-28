import type { OpenAPIObject } from "@nestjs/swagger";
import spec from "../../docs/openapi.json";
import { snapshotSchemas } from "./snapshot.schema";

export function apiDocument(): OpenAPIObject {
	// OpenAPI's component references differ from the validator's JSON Schema refs.
	const schemas = JSON.parse(
		JSON.stringify(snapshotSchemas).replaceAll(
			"#/$defs/",
			"#/components/schemas/",
		),
	) as Record<string, unknown>;
	return {
		...spec,
		components: {
			...spec.components,
			schemas: { ...spec.components.schemas, ...schemas },
		},
	} as OpenAPIObject;
}
