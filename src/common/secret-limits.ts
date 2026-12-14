/**
 * Shortest secret the system accepts. The Dockwatch redactor does not mask anything shorter
 * (it would shred ordinary text), so a stored key must be at least this long to be maskable.
 * One constant shared by the redactor, the secret store and the admin route.
 */
export const MIN_SECRET_LEN = 4;
