import { describe, it, expect } from 'vitest';
import { SCENARIO, STRUCTURE_SCENARIO_POSES } from '../../src/server/rooms/scenarioLayouts.js';
import { laidPose } from '../../src/server/rooms/prebuiltPoses.js';
import { SCENARIO_TURRET_OFFSET } from '../e2e/helpers/scenarioTurret.js';

describe('fx-turrets e2e: the scenario Turret offset matches the laid base', () => {
  it('SCENARIO_TURRET_OFFSET is the laid Turret minus the pilot spawn (within 5 u)', () => {
    const t = laidPose(STRUCTURE_SCENARIO_POSES, 'turret');
    expect(Math.abs(t.x - SCENARIO.spawn.x - SCENARIO_TURRET_OFFSET.dx)).toBeLessThan(5);
    expect(Math.abs(t.y - SCENARIO.spawn.y - SCENARIO_TURRET_OFFSET.dy)).toBeLessThan(5);
  });
});
