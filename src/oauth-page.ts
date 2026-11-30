/** The hook the patched @opencode/core reads to replace "OpenCode" in the authorization result page. */
export const OAUTH_PAGE_HOOK = Symbol.for("bv-agent.oauthPage");

export function installOauthPageBrand(brand: string | undefined) {
  (globalThis as Record<symbol, unknown>)[OAUTH_PAGE_HOOK] = brand;
}
