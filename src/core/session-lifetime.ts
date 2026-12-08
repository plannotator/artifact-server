import {Schema} from "effect";

/** Browser session lifetime when an operator does not configure one. */
export const defaultSessionLifetimeHours = 12;

/** Longest browser session lifetime an operator may configure. */
export const maximumSessionLifetimeHours = 720;

const configurableSessionLifetimeHours = Schema.isBetween({
  minimum: 1,
  maximum: maximumSessionLifetimeHours,
});

/**
 * Whole hours a browser session lasts after sign-in. The lifetime is absolute:
 * using the session never extends it.
 */
export const SessionLifetimeHours = Schema.Int.check(
  configurableSessionLifetimeHours,
);

/** Session lifetime hours read from configuration text such as an environment variable. */
export const SessionLifetimeHoursFromString = Schema.NumberFromString.check(
  Schema.isInt(),
  configurableSessionLifetimeHours,
);

/** Converts a validated session lifetime from hours to milliseconds. */
export function sessionLifetimeMillisecondsFromHours(hours: number): number {
  return hours * 60 * 60 * 1_000;
}
