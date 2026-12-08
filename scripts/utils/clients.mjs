import { $ } from "execa"
import ora from "ora"

import { auth0ApiCall, throwIfApiError } from "./auth0-api.mjs"
import { ChangeAction, createChangeItem } from "./change-plan.mjs"

// Constants
export const APP_BASE_URL = "http://localhost:3000"
export const MANAGEMENT_CLIENT_NAME = "SaaStart Management"
export const DASHBOARD_CLIENT_NAME = "SaaStart Dashboard"

/**
 * Fail early when a client's secret wasn't returned, instead of writing "undefined" to .env.local
 */
export function requireClientSecret(client, name) {
  if (!client?.client_secret) {
    throw new Error(
      `The ${name} client's secret wasn't returned, even with auth0 apps show --reveal-secrets, so it can't be written to .env.local. The Auth0 CLI login needs the read:client_keys scope to read it. An interactive "auth0 login" requests it, but a client-credentials login only has the scopes its application was granted. Log in again with that scope and run the bootstrap again.`
    )
  }
  return client
}

// Auth0 CLI 1.38 and later leave client_secret out of every `auth0 api` response unless
// --reveal-secrets is passed, and `apps show --reveal-secrets` works on every version.
async function revealClientSecret(clientId) {
  try {
    const { stdout } = await $`auth0 apps show ${clientId} --reveal-secrets --json --no-input`
    return JSON.parse(stdout)?.client_secret || undefined
  } catch {
    return undefined
  }
}

// The CLI exits 0 on API errors, so an error body can come back as the read-back client.
async function readBackClient(client, readBack, name) {
  if (readBack) {
    throwIfApiError(readBack, `Couldn't read the ${name} client back`)
  }
  const merged = mergeReadBack(client, readBack)
  const secret = await revealClientSecret(merged.client_id)
  return secret ? { ...merged, client_secret: secret } : merged
}

function mergeReadBack(client, readBack) {
  const body = readBack && !readBack.statusCode ? readBack : {}
  return {
    ...client,
    ...body,
    client_secret: body.client_secret ?? client.client_secret,
  }
}

// My Organization settings shared by the dashboard client and the default Organization Template.
// A template that applies to an organization is used as a whole, so it must carry these too.
export const MY_ORG_CONNECTION_DELETION_BEHAVIOR = "allow_if_empty"
export const MY_ORG_ALLOWED_STRATEGIES = [
  "pingfederate",
  "adfs",
  "waad",
  "google-apps",
  "okta",
  "oidc",
  "samlp",
]
export const MY_ORG_THIRD_PARTY_CLIENT_ACCESS = {
  default_value: "block",
  allowed_values: ["block", "allow"],
}

/** The settings above, plus the client that invitations land on. */
export function myOrgSharedSettings(invitationLandingClientId) {
  const settings = {
    connection_deletion_behavior: MY_ORG_CONNECTION_DELETION_BEHAVIOR,
    allowed_strategies: [...MY_ORG_ALLOWED_STRATEGIES],
    third_party_client_access: {
      ...MY_ORG_THIRD_PARTY_CLIENT_ACCESS,
      allowed_values: [...MY_ORG_THIRD_PARTY_CLIENT_ACCESS.allowed_values],
    },
  }
  if (invitationLandingClientId) {
    settings.invitation_landing_client_id = invitationLandingClientId
  }
  return settings
}

const MANAGEMENT_API_SCOPES = [
  // Users
  "read:users",
  "update:users",
  "delete:users",
  "create:users",
  // Connections
  "read:connections",
  "update:connections",
  "delete:connections",
  "create:connections",
  // Organizations
  "read:organizations_summary",
  "read:organizations",
  "update:organizations",
  "create:organizations",
  "delete:organizations",
  "create:organization_members",
  "read:organization_members",
  "delete:organization_members",
  "create:organization_connections",
  "read:organization_connections",
  "update:organization_connections",
  "delete:organization_connections",
  "create:organization_member_roles",
  "read:organization_member_roles",
  "delete:organization_member_roles",
  "create:organization_invitations",
  "read:organization_invitations",
  "delete:organization_invitations",
  // MFA Enrollment
  "read:guardian_factors",
  "read:authentication_methods",
  "delete:authentication_methods",
  "create:guardian_enrollment_tickets",
  // SCIM
  "create:scim_token",
  "read:scim_token",
  "delete:scim_token",
  "read:scim_config",
  "create:scim_config",
  "update:scim_config",
  "delete:scim_config",
]

// ============================================================================
// CHECK FUNCTIONS - Determine what changes are needed
// ============================================================================

/**
 * Check if Management Client needs changes
 * Fetches full client details including client_secret
 */
export async function checkManagementClientChanges(existingClients) {
  const existingClient = existingClients.find(
    (c) => c.name === MANAGEMENT_CLIENT_NAME
  )

  const desiredCallbacks = [`${APP_BASE_URL}/onboarding/callback`]
  const desiredLogoutUrls = [APP_BASE_URL]

  if (!existingClient) {
    return createChangeItem(ChangeAction.CREATE, {
      resource: "Management Client",
      name: MANAGEMENT_CLIENT_NAME,
    })
  }

  // Fetch full client details including client_secret
  const { stdout } =
    await $`auth0 api get clients/${existingClient.client_id}?fields=client_id,name,client_secret,app_type,callbacks,allowed_logout_urls`
  const fullClient = await readBackClient(
    existingClient,
    JSON.parse(stdout),
    MANAGEMENT_CLIENT_NAME
  )

  // Check if updates are needed - only add missing URLs
  const missingCallbacks = desiredCallbacks.filter(
    (cb) => !fullClient.callbacks?.includes(cb)
  )
  const missingLogoutUrls = desiredLogoutUrls.filter(
    (url) => !fullClient.allowed_logout_urls?.includes(url)
  )
  const wrongAppType = fullClient.app_type !== "regular_web"

  const needsUpdate =
    missingCallbacks.length > 0 || missingLogoutUrls.length > 0 || wrongAppType

  if (needsUpdate) {
    const changes = []
    if (missingCallbacks.length > 0)
      changes.push(`Add ${missingCallbacks.length} callback(s)`)
    if (missingLogoutUrls.length > 0)
      changes.push(`Add ${missingLogoutUrls.length} logout URL(s)`)
    if (wrongAppType) changes.push("Set app_type to regular_web")

    return createChangeItem(ChangeAction.UPDATE, {
      resource: "Management Client",
      name: MANAGEMENT_CLIENT_NAME,
      existing: fullClient,
      updates: {
        missingCallbacks,
        missingLogoutUrls,
        wrongAppType,
      },
      summary: changes.join(", "),
    })
  }

  return createChangeItem(ChangeAction.SKIP, {
    resource: "Management Client",
    name: MANAGEMENT_CLIENT_NAME,
    existing: fullClient,
  })
}

/**
 * Check if Management API Client Grant needs changes
 */
export function checkManagementClientGrantChanges(
  clientId,
  existingGrants,
  domain
) {
  const existingGrant = existingGrants.find(
    (g) =>
      g.client_id === clientId && g.audience === `https://${domain}/api/v2/`
  )

  if (!existingGrant) {
    return createChangeItem(ChangeAction.CREATE, {
      resource: "Management API Client Grant",
      clientId,
      scopes: MANAGEMENT_API_SCOPES,
    })
  }

  // Check if we need to add any missing scopes
  const existingScopes = existingGrant.scope || []
  const missingScopes = MANAGEMENT_API_SCOPES.filter(
    (scope) => !existingScopes.includes(scope)
  )

  if (missingScopes.length > 0) {
    return createChangeItem(ChangeAction.UPDATE, {
      resource: "Management API Client Grant",
      existing: existingGrant,
      updates: {
        missingScopes,
      },
      summary: `Add ${missingScopes.length} scope(s)`,
    })
  }

  return createChangeItem(ChangeAction.SKIP, {
    resource: "Management API Client Grant",
    existing: existingGrant,
  })
}

/**
 * Check if Dashboard Client needs changes
 */
export async function checkDashboardClientChanges(
  existingClients,
  connectionProfileId,
  userAttributeProfileId,
  domain,
  myOrgApiScopes = [],
  myAccountApiScopes = []
) {
  const existingClient = existingClients.find(
    (c) => c.name === DASHBOARD_CLIENT_NAME
  )

  const desiredCallbacks = [`${APP_BASE_URL}/auth/callback`]
  const desiredLogoutUrls = [APP_BASE_URL]

  if (!existingClient) {
    return createChangeItem(ChangeAction.CREATE, {
      resource: "Dashboard Client",
      name: DASHBOARD_CLIENT_NAME,
      connectionProfileId,
      userAttributeProfileId,
    })
  }

  // Fetch full client details to get my_organization_configuration
  // (not included in the list response)
  const fullClient = await auth0ApiCall(
    "get",
    `clients/${existingClient.client_id}`
  )
  const clientToCheck = await readBackClient(
    existingClient,
    fullClient,
    DASHBOARD_CLIENT_NAME
  )

  // Check if updates are needed
  const missingCallbacks = desiredCallbacks.filter(
    (cb) => !clientToCheck.callbacks?.includes(cb)
  )
  const missingLogoutUrls = desiredLogoutUrls.filter(
    (url) => !clientToCheck.allowed_logout_urls?.includes(url)
  )
  const wrongAppType = clientToCheck.app_type !== "regular_web"

  // Check if my_org config needs update
  // If profiles are TO_BE_CREATED, we'll need to update after creating them
  // Otherwise, check if current config matches desired IDs
  const myOrgConfigNeedsUpdate =
    connectionProfileId === "TO_BE_CREATED" ||
    userAttributeProfileId === "TO_BE_CREATED" ||
    !clientToCheck.my_organization_configuration ||
    clientToCheck.my_organization_configuration.connection_profile_id !==
      connectionProfileId ||
    clientToCheck.my_organization_configuration.user_attribute_profile_id !==
      userAttributeProfileId ||
    clientToCheck.my_organization_configuration.invitation_landing_client_id !==
      clientToCheck.client_id ||
    !clientToCheck.my_organization_configuration.third_party_client_access

  const organizationSettingsNeedUpdate =
    clientToCheck.organization_require_behavior !== "post_login_prompt" ||
    clientToCheck.organization_usage !== "require"

  // Check refresh token policies (MRRT) for both APIs.
  let refreshTokenPoliciesNeedUpdate = false

  if (myOrgApiScopes.length > 0) {
    const hasMyOrgPolicy = clientToCheck.refresh_token?.policies?.some(
      (policy) =>
        policy.audience === `https://${domain}/my-org/` &&
        policy.scope?.slice().sort().toString() ===
          myOrgApiScopes.slice().sort().toString()
    )
    if (!hasMyOrgPolicy) {
      refreshTokenPoliciesNeedUpdate = true
    }
  }

  if (myAccountApiScopes.length > 0) {
    const hasMyAccountPolicy = clientToCheck.refresh_token?.policies?.some(
      (policy) =>
        policy.audience === `https://${domain}/me/` &&
        policy.scope?.slice().sort().toString() ===
          myAccountApiScopes.slice().sort().toString()
    )
    if (!hasMyAccountPolicy) {
      refreshTokenPoliciesNeedUpdate = true
    }
  }

  const refreshTokenRotationNeedsUpdate =
    clientToCheck.refresh_token?.rotation_type !== "rotating"

  const refreshTokenNeedsUpdate =
    refreshTokenPoliciesNeedUpdate || refreshTokenRotationNeedsUpdate

  const needsUpdate =
    missingCallbacks.length > 0 ||
    missingLogoutUrls.length > 0 ||
    wrongAppType ||
    myOrgConfigNeedsUpdate ||
    organizationSettingsNeedUpdate ||
    refreshTokenNeedsUpdate

  if (needsUpdate) {
    const changes = []
    if (missingCallbacks.length > 0)
      changes.push(`Add ${missingCallbacks.length} callback(s)`)
    if (missingLogoutUrls.length > 0)
      changes.push(`Add ${missingLogoutUrls.length} logout URL(s)`)
    if (wrongAppType) changes.push("Set app_type to regular_web")
    if (myOrgConfigNeedsUpdate) changes.push("Update My Org configuration")
    if (organizationSettingsNeedUpdate)
      changes.push("Update organization settings")
    if (refreshTokenNeedsUpdate) changes.push("Update refresh token settings")

    return createChangeItem(ChangeAction.UPDATE, {
      resource: "Dashboard Client",
      name: DASHBOARD_CLIENT_NAME,
      existing: clientToCheck,
      updates: {
        missingCallbacks,
        missingLogoutUrls,
        wrongAppType,
        myOrgConfigNeedsUpdate,
        organizationSettingsNeedUpdate,
        refreshTokenNeedsUpdate,
        connectionProfileId,
        userAttributeProfileId,
      },
      summary: changes.join(", "),
    })
  }

  return createChangeItem(ChangeAction.SKIP, {
    resource: "Dashboard Client",
    name: DASHBOARD_CLIENT_NAME,
    existing: clientToCheck,
  })
}

/**
 * Check if My Org API Client Grant needs changes
 */
export function checkMyOrgClientGrantChanges(
  clientId,
  existingGrants,
  domain,
  myOrgApiScopes
) {
  const existingGrant = existingGrants.find(
    (g) =>
      g.client_id === clientId && g.audience === `https://${domain}/my-org/`
  )

  if (!existingGrant) {
    return createChangeItem(ChangeAction.CREATE, {
      resource: "My Org API Client Grant",
      clientId,
      scopes: myOrgApiScopes,
    })
  }

  // Check if we need to add any missing scopes
  const existingScopes = existingGrant.scope || []
  const missingScopes = myOrgApiScopes.filter(
    (scope) => !existingScopes.includes(scope)
  )

  if (missingScopes.length > 0) {
    return createChangeItem(ChangeAction.UPDATE, {
      resource: "My Org API Client Grant",
      existing: existingGrant,
      updates: {
        missingScopes,
      },
      summary: `Add ${missingScopes.length} scope(s)`,
    })
  }

  return createChangeItem(ChangeAction.SKIP, {
    resource: "My Org API Client Grant",
    existing: existingGrant,
  })
}

/**
 * Check if My Account API Client Grant needs changes
 */
export function checkMyAccountClientGrantChanges(
  clientId,
  existingGrants,
  domain,
  myAccountApiScopes
) {
  const existingGrant = existingGrants.find(
    (g) => g.client_id === clientId && g.audience === `https://${domain}/me/`
  )

  if (!existingGrant) {
    return createChangeItem(ChangeAction.CREATE, {
      resource: "My Account API Client Grant",
      clientId,
      scopes: myAccountApiScopes,
    })
  }

  // Check if we need to add any missing scopes
  const existingScopes = existingGrant.scope || []
  const missingScopes = myAccountApiScopes.filter(
    (scope) => !existingScopes.includes(scope)
  )

  if (missingScopes.length > 0) {
    return createChangeItem(ChangeAction.UPDATE, {
      resource: "My Account API Client Grant",
      existing: existingGrant,
      updates: {
        missingScopes,
      },
      summary: `Add ${missingScopes.length} scope(s)`,
    })
  }

  return createChangeItem(ChangeAction.SKIP, {
    resource: "My Account API Client Grant",
    existing: existingGrant,
  })
}

// ============================================================================
// APPLY FUNCTIONS - Execute changes based on cached plan
// ============================================================================

/**
 * Build refresh token policies (MRRT) for both APIs.
 * Each audience gets a policy so the session refresh token can mint
 * tokens for that audience on demand.
 * @param {string} domain - The tenant domain
 * @param {string[]} myOrgApiScopes - My Org API scopes
 * @param {string[]} myAccountApiScopes - My Account API scopes
 * @returns {object[]} Array of refresh token policies
 */
function buildRefreshTokenPolicies(domain, myOrgApiScopes, myAccountApiScopes) {
  const policies = []

  if (myOrgApiScopes.length > 0) {
    policies.push({
      audience: `https://${domain}/my-org/`,
      scope: myOrgApiScopes,
    })
  }

  if (myAccountApiScopes.length > 0) {
    policies.push({
      audience: `https://${domain}/me/`,
      scope: myAccountApiScopes,
    })
  }

  return policies
}

/**
 * Apply Management Client changes
 */
export async function applyManagementClientChanges(changePlan) {
  if (changePlan.action === ChangeAction.SKIP) {
    const spinner = ora({
      text: `${MANAGEMENT_CLIENT_NAME} client is up to date`,
    }).start()
    spinner.succeed()
    return changePlan.existing
  }

  if (changePlan.action === ChangeAction.CREATE) {
    const spinner = ora({
      text: `Creating ${MANAGEMENT_CLIENT_NAME} client`,
    }).start()

    try {
      const desiredCallbacks = [`${APP_BASE_URL}/onboarding/callback`]
      const desiredLogoutUrls = [APP_BASE_URL]

      // prettier-ignore
      const createClientArgs = [
        "apps", "create",
        "--name", MANAGEMENT_CLIENT_NAME,
        "--description", "The SaaStart client to manage tenant resources and facilitate account creation.",
        "--callbacks", desiredCallbacks[0],
        "--logout-urls", desiredLogoutUrls[0],
        "--type", "regular",
        "--reveal-secrets", "--json", "--no-input"
      ];

      const { stdout } = await $`auth0 ${createClientArgs}`
      const client = JSON.parse(stdout)

      // Fetch full client details including client_secret to ensure we have it
      const { stdout: fullClientStdout } =
        await $`auth0 api get clients/${client.client_id}?fields=client_id,name,client_secret,app_type,callbacks,allowed_logout_urls`
      const fullClient = JSON.parse(fullClientStdout)

      const created = await readBackClient(
        client,
        fullClient,
        MANAGEMENT_CLIENT_NAME
      )
      spinner.succeed(`Created ${MANAGEMENT_CLIENT_NAME} client`)
      return created
    } catch (e) {
      spinner.fail(`Failed to create the ${MANAGEMENT_CLIENT_NAME} client`)
      throw e
    }
  }

  if (changePlan.action === ChangeAction.UPDATE) {
    const spinner = ora({
      text: `Updating ${MANAGEMENT_CLIENT_NAME} client configuration`,
    }).start()

    try {
      const { existing, updates } = changePlan
      const updateData = {}

      if (updates.missingCallbacks.length > 0) {
        updateData.callbacks = [
          ...(existing.callbacks || []),
          ...updates.missingCallbacks,
        ]
      }

      if (updates.missingLogoutUrls.length > 0) {
        updateData.allowed_logout_urls = [
          ...(existing.allowed_logout_urls || []),
          ...updates.missingLogoutUrls,
        ]
      }

      if (updates.wrongAppType) {
        updateData.app_type = "regular_web"
      }

      await auth0ApiCall("patch", `clients/${existing.client_id}`, updateData)

      // Fetch updated client with client_secret to return
      const { stdout } =
        await $`auth0 api get clients/${existing.client_id}?fields=client_id,name,client_secret,app_type,callbacks,allowed_logout_urls`
      const updated = await readBackClient(
        existing,
        JSON.parse(stdout),
        MANAGEMENT_CLIENT_NAME
      )
      spinner.succeed(`Updated ${MANAGEMENT_CLIENT_NAME} client`)
      return updated
    } catch (e) {
      spinner.fail(`Failed to update ${MANAGEMENT_CLIENT_NAME} client`)
      throw e
    }
  }
}

/**
 * Apply Management API Client Grant changes
 */
export async function applyManagementClientGrantChanges(
  changePlan,
  domain,
  clientId
) {
  if (changePlan.action === ChangeAction.SKIP) {
    const spinner = ora({
      text: `Management API Client Grant is up to date`,
    }).start()
    spinner.succeed()
    return changePlan.existing
  }

  if (changePlan.action === ChangeAction.CREATE) {
    const spinner = ora({
      text: `Creating Management API Client Grant`,
    }).start()

    try {
      // prettier-ignore
      const createClientGrantArgs = [
        "api", "post", "client-grants",
        "--data", JSON.stringify({
          client_id: clientId,
          audience: `https://${domain}/api/v2/`,
          scope: MANAGEMENT_API_SCOPES
        }),
      ];

      await $`auth0 ${createClientGrantArgs}`
      spinner.succeed(`Created Management API Client Grant`)
    } catch (e) {
      spinner.fail(`Failed to create Management API Client Grant`)
      throw e
    }
  }

  if (changePlan.action === ChangeAction.UPDATE) {
    const spinner = ora({
      text: `Adding missing scopes to Management API Client Grant`,
    }).start()

    try {
      const { existing, updates } = changePlan
      const existingScopes = existing.scope || []
      const updatedScopes = [...existingScopes, ...updates.missingScopes]

      await auth0ApiCall("patch", `client-grants/${existing.id}`, {
        scope: updatedScopes,
      })
      spinner.succeed(
        `Updated Management API Client Grant with ${updates.missingScopes.length} new scope(s)`
      )
      return existing
    } catch (e) {
      spinner.fail(`Failed to update Management API Client Grant`)
      throw e
    }
  }
}

/**
 * Apply Dashboard Client changes
 */
export async function applyDashboardClientChanges(
  changePlan,
  connectionProfileId,
  userAttributeProfileId,
  domain,
  myOrgApiScopes = [],
  myAccountApiScopes = []
) {
  if (changePlan.action === ChangeAction.SKIP) {
    const spinner = ora({
      text: `${DASHBOARD_CLIENT_NAME} client is up to date`,
    }).start()
    spinner.succeed()
    return changePlan.existing
  }

  if (changePlan.action === ChangeAction.CREATE) {
    const spinner = ora({
      text: `Creating ${DASHBOARD_CLIENT_NAME} client`,
    }).start()

    try {
      const desiredCallbacks = [`${APP_BASE_URL}/auth/callback`]
      const desiredLogoutUrls = [APP_BASE_URL]

      // Build refresh token policies (MRRT) for both APIs
      const refreshTokenPolicies = buildRefreshTokenPolicies(
        domain,
        myOrgApiScopes,
        myAccountApiScopes
      )

      // prettier-ignore
      const createClientArgs = [
        "api", "post", "clients",
        "--data", JSON.stringify({
          name: DASHBOARD_CLIENT_NAME,
          description: "The client to facilitate login to the dashboard in the context of an organization.",
          callbacks: desiredCallbacks,
          allowed_logout_urls: desiredLogoutUrls,
          initiate_login_uri: "https://example.com/auth/login",
          app_type: "regular_web",
          oidc_conformant: true,
          is_first_party: true,
          grant_types: ["authorization_code", "refresh_token"],
          organization_require_behavior: "post_login_prompt",
          organization_usage: "require",
          jwt_configuration: {
            alg: "RS256",
            lifetime_in_seconds: 36000,
            secret_encoded: false,
          },
          refresh_token: {
            expiration_type: "expiring",
            rotation_type: "rotating",
            token_lifetime: 31557600,
            idle_token_lifetime: 2592000,
            leeway: 0,
            infinite_token_lifetime: false,
            infinite_idle_token_lifetime: false,
            policies: refreshTokenPolicies,
          },
          my_organization_configuration: {
            connection_profile_id: connectionProfileId,
            user_attribute_profile_id: userAttributeProfileId,
            ...myOrgSharedSettings(),
          },
        }),
      ];

      const { stdout } = await $`auth0 ${createClientArgs}`
      const client = JSON.parse(stdout)

      // Update the client to set invitation_landing_client_id to itself
      await auth0ApiCall("patch", `clients/${client.client_id}`, {
        my_organization_configuration: {
          connection_profile_id: connectionProfileId,
          user_attribute_profile_id: userAttributeProfileId,
          ...myOrgSharedSettings(client.client_id),
        },
      })

      // Fetch full client details including client_secret
      const { stdout: fullClientStdout } =
        await $`auth0 api get clients/${client.client_id}?fields=client_id,name,client_secret,app_type,callbacks,allowed_logout_urls,my_organization_configuration,organization_require_behavior,organization_usage,refresh_token`
      const fullClient = JSON.parse(fullClientStdout)

      const created = await readBackClient(
        client,
        fullClient,
        DASHBOARD_CLIENT_NAME
      )
      spinner.succeed(`Created ${DASHBOARD_CLIENT_NAME} client`)
      return created
    } catch (e) {
      spinner.fail(`Failed to create the ${DASHBOARD_CLIENT_NAME} client`)
      throw e
    }
  }

  if (changePlan.action === ChangeAction.UPDATE) {
    const spinner = ora({
      text: `Updating ${DASHBOARD_CLIENT_NAME} client configuration`,
    }).start()

    try {
      const { existing, updates } = changePlan
      const updateData = {}

      if (updates.missingCallbacks.length > 0) {
        updateData.callbacks = [
          ...(existing.callbacks || []),
          ...updates.missingCallbacks,
        ]
      }

      if (updates.missingLogoutUrls.length > 0) {
        updateData.allowed_logout_urls = [
          ...(existing.allowed_logout_urls || []),
          ...updates.missingLogoutUrls,
        ]
      }

      if (updates.wrongAppType) {
        updateData.app_type = "regular_web"
      }

      if (updates.organizationSettingsNeedUpdate) {
        updateData.organization_require_behavior = "post_login_prompt"
        updateData.organization_usage = "require"
      }

      if (updates.myOrgConfigNeedsUpdate) {
        updateData.my_organization_configuration = {
          connection_profile_id: connectionProfileId,
          user_attribute_profile_id: userAttributeProfileId,
          ...myOrgSharedSettings(existing.client_id),
        }
      }

      if (updates.refreshTokenNeedsUpdate) {
        const existingPolicies = existing.refresh_token?.policies || []
        let newPolicies = [...existingPolicies]

        // Handle My Org policy - add/replace without dropping others
        if (myOrgApiScopes.length > 0) {
          const desiredMyOrgPolicy = {
            audience: `https://${domain}/my-org/`,
            scope: myOrgApiScopes,
          }

          const hasMyOrgPolicy = existingPolicies.some(
            (policy) =>
              policy.audience === desiredMyOrgPolicy.audience &&
              policy.scope?.slice().sort().toString() ===
                myOrgApiScopes.slice().sort().toString()
          )

          if (!hasMyOrgPolicy) {
            // Remove any existing My Org policy with wrong scopes, then add
            newPolicies = newPolicies.filter(
              (p) => p.audience !== desiredMyOrgPolicy.audience
            )
            newPolicies.push(desiredMyOrgPolicy)
          }
        }

        // Handle My Account policy - add/replace without dropping others
        if (myAccountApiScopes.length > 0) {
          const desiredMyAccountPolicy = {
            audience: `https://${domain}/me/`,
            scope: myAccountApiScopes,
          }

          const hasMyAccountPolicy = existingPolicies.some(
            (policy) =>
              policy.audience === desiredMyAccountPolicy.audience &&
              policy.scope?.slice().sort().toString() ===
                myAccountApiScopes.slice().sort().toString()
          )

          if (!hasMyAccountPolicy) {
            newPolicies = newPolicies.filter(
              (p) => p.audience !== desiredMyAccountPolicy.audience
            )
            newPolicies.push(desiredMyAccountPolicy)
          }
        }

        updateData.refresh_token = {
          ...(existing.refresh_token || {}),
          expiration_type: "expiring",
          rotation_type: "rotating",
          policies: newPolicies,
        }
        updateData.is_first_party = true
      }

      await auth0ApiCall("patch", `clients/${existing.client_id}`, updateData)

      // Fetch updated client with client_secret to return
      const { stdout } =
        await $`auth0 api get clients/${existing.client_id}?fields=client_id,name,client_secret,app_type,callbacks,allowed_logout_urls,my_organization_configuration,organization_require_behavior,organization_usage,refresh_token`
      const updated = await readBackClient(
        existing,
        JSON.parse(stdout),
        DASHBOARD_CLIENT_NAME
      )
      spinner.succeed(`Updated ${DASHBOARD_CLIENT_NAME} client`)
      return updated
    } catch (e) {
      spinner.fail(`Failed to update ${DASHBOARD_CLIENT_NAME} client`)
      throw e
    }
  }
}

/**
 * Apply My Org API Client Grant changes
 */
export async function applyMyOrgClientGrantChanges(
  changePlan,
  domain,
  clientId
) {
  if (changePlan.action === ChangeAction.SKIP) {
    const spinner = ora({
      text: `My Org API Client Grant is up to date`,
    }).start()
    spinner.succeed()
    return changePlan.existing
  }

  if (changePlan.action === ChangeAction.CREATE) {
    const spinner = ora({
      text: `Creating ${DASHBOARD_CLIENT_NAME} client grants for My Org API`,
    }).start()

    try {
      // prettier-ignore
      const createClientGrantArgs = [
        "api", "post", "client-grants",
        "--data", JSON.stringify({
          client_id: clientId,
          audience: `https://${domain}/my-org/`,
          scope: changePlan.scopes,
          subject_type: "user"
        }),
      ];

      await $`auth0 ${createClientGrantArgs}`
      spinner.succeed(`Created My Org API Client Grant`)
    } catch (e) {
      spinner.fail(
        `Failed to create the ${DASHBOARD_CLIENT_NAME} client grants for My Organization API`
      )
      throw e
    }
  }

  if (changePlan.action === ChangeAction.UPDATE) {
    const spinner = ora({
      text: `Adding missing scopes to My Org API Client Grant`,
    }).start()

    try {
      const { existing, updates } = changePlan
      const existingScopes = existing.scope || []
      const updatedScopes = [...existingScopes, ...updates.missingScopes]

      await auth0ApiCall("patch", `client-grants/${existing.id}`, {
        scope: updatedScopes,
      })
      spinner.succeed(
        `Updated My Org API Client Grant with ${updates.missingScopes.length} new scope(s)`
      )
      return existing
    } catch (e) {
      spinner.fail(`Failed to update My Org API Client Grant`)
      throw e
    }
  }
}

/**
 * Apply My Account API Client Grant changes
 */
export async function applyMyAccountClientGrantChanges(
  changePlan,
  domain,
  clientId
) {
  if (changePlan.action === ChangeAction.SKIP) {
    const spinner = ora({
      text: `My Account API Client Grant is up to date`,
    }).start()
    spinner.succeed()
    return changePlan.existing
  }

  if (changePlan.action === ChangeAction.CREATE) {
    const spinner = ora({
      text: `Creating ${DASHBOARD_CLIENT_NAME} client grants for My Account API`,
    }).start()

    try {
      // prettier-ignore
      const createClientGrantArgs = [
        "api", "post", "client-grants",
        "--data", JSON.stringify({
          client_id: clientId,
          audience: `https://${domain}/me/`,
          scope: changePlan.scopes,
          subject_type: "user"
        }),
      ];

      await $`auth0 ${createClientGrantArgs}`
      spinner.succeed(`Created My Account API Client Grant`)
    } catch (e) {
      spinner.fail(
        `Failed to create the ${DASHBOARD_CLIENT_NAME} client grants for My Account API`
      )
      throw e
    }
  }

  if (changePlan.action === ChangeAction.UPDATE) {
    const spinner = ora({
      text: `Adding missing scopes to My Account API Client Grant`,
    }).start()

    try {
      const { existing, updates } = changePlan
      const existingScopes = existing.scope || []
      const updatedScopes = [...existingScopes, ...updates.missingScopes]

      await auth0ApiCall("patch", `client-grants/${existing.id}`, {
        scope: updatedScopes,
      })
      spinner.succeed(
        `Updated My Account API Client Grant with ${updates.missingScopes.length} new scope(s)`
      )
      return existing
    } catch (e) {
      spinner.fail(`Failed to update My Account API Client Grant`)
      throw e
    }
  }
}
