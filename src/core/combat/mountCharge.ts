/**
 * Charge-up rules shared by both sides (#15): a charge weapon
 * (`WeaponDefBase.chargeTicks`) begins a charge on the trigger and fires
 * `chargeTicks` later. The server's charge store (`MountCharges`) and the
 * client's fire control (`FireControlClient`) read the SAME clock rules here,
 * so the client never shows a shot the server's gate would still hold.
 */

/** A mount that is not charging (the charge-start sentinel; ticks are ≥ 0). */
export const NOT_CHARGING = -1;

/** The charge that began on tick `start` (`NOT_CHARGING` = none) has run its
 *  full `chargeTicks` by tick `now`: the gun holds a full charge and fires
 *  the moment its normal fire gates pass. */
export function chargeDone(start: number, now: number, chargeTicks: number): boolean {
  return start !== NOT_CHARGING && now - start >= chargeTicks;
}

/** A charge's length: the weapon's `chargeTicks`, under the testMode
 *  `chargeTicksCap` when one is set (undefined = the weapon's own). */
export function cappedChargeTicks(chargeTicks: number, cap: number | undefined): number {
  return cap !== undefined && cap < chargeTicks ? cap : chargeTicks;
}
