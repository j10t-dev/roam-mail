import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { hotSwapProbe } from "@earendil-works/pi-roam/v1/testing";
import { PLUGIN } from "./world.ts";

it("GIVEN a running Roam WHEN the plugin is applied anew THEN none of its old code stays", async () => {
	const report = await hotSwapProbe({ lane: "idle", plugins: [PLUGIN] }, context);
	assert.deepEqual([...report.retained, ...report.applyFailures], [], report.text);
});
