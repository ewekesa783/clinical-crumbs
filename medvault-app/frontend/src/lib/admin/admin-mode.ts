/**
 * True only in the dedicated Android administrator build.
 *
 * The standard web/PWA and Android release builds do not set this flag.
 */
export const isAdminBuild = import.meta.env.VITE_ADMIN_MODE === 'true';
