/**
 * Where `structure-scenario-test`'s laid Turret sits from the pilot's spawn
 * (world units, rounded). Plain numbers: Playwright loads specs with Node's
 * strip-only type stripping, which cannot load the server modules that lay
 * the base (`scenarioLayouts`, `prebuiltPoses`). The unit test
 * `tests/unit/scenarioTurretOffset.test.ts` holds them in step with the layout.
 */
export const SCENARIO_TURRET_OFFSET = { dx: -675, dy: -1501 } as const;
