/**
 * Signs in to another organization and comes back to `returnTo`.
 * Switching needs a new organization-scoped session, and auth routes need a full navigation.
 */
export function signInToOrganization(organizationId: string, returnTo: string) {
  const params = new URLSearchParams({ organization: organizationId, returnTo })
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign(`/auth/login?${params.toString()}`)
}
