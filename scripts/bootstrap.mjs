#!/usr/bin/env node
import {
  applyActionTriggerBindingsChanges,
  applyAddDefaultRoleActionChanges,
  applyAddRoleToTokensActionChanges,
  applySecurityPoliciesActionChanges,
} from "./utils/actions.mjs"
import { createApplyTracker } from "./utils/apply-tracker.mjs"
import { applyBrandingChanges } from "./utils/branding.mjs"
// Import apply functions
import {
  applyDashboardClientChanges,
  applyManagementClientChanges,
  applyManagementClientGrantChanges,
  applyMyAccountClientGrantChanges,
  applyMyOrgClientGrantChanges,
  DASHBOARD_CLIENT_NAME,
  MANAGEMENT_CLIENT_NAME,
  requireClientSecret,
} from "./utils/clients.mjs"
import {
  applyConnectionProfileChanges,
  applyDatabaseConnectionChanges,
} from "./utils/connections.mjs"
import {
  buildChangePlan,
  discoverExistingResources,
  displayChangePlan,
} from "./utils/discovery.mjs"
import { writeEnvFile } from "./utils/env-writer.mjs"
import { confirmWithUser } from "./utils/helpers.mjs"
import { applyOrganizationTemplateChanges } from "./utils/organization-templates.mjs"
import { applyUserAttributeProfileChanges } from "./utils/profiles.mjs"
import {
  applyMyAccountResourceServerChanges,
  applyMyOrgResourceServerChanges,
  MYORG_API_SCOPES,
} from "./utils/resource-servers.mjs"
import {
  applyAdminRoleChanges,
  applyMemberRoleChanges,
} from "./utils/roles.mjs"
import { preflightCliScopes } from "./utils/scope-check.mjs"
import {
  applyEmailTemplatesChanges,
  applyMFAFactorsChanges,
  applyPromptSettingsChanges,
  applyTenantSettingsChanges,
} from "./utils/tenant-config.mjs"
import {
  checkAuth0CLI,
  checkNodeVersion,
  validateAuth0Session,
  validateRequiredScopes,
  validateTenant,
} from "./utils/validation.mjs"

// Set once the apply phase starts, so the top-level handler can say what was applied.
let applyTracker = null

// ============================================================================
// Main Bootstrap Flow
// ============================================================================

async function main() {
  console.log("\n🚀 Auth0 B2B SaaS Starter - Bootstrap Script\n")

  // Parse command-line arguments
  const args = process.argv.slice(2)

  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node scripts/bootstrap.mjs <tenant-domain>")
    console.log("\nArguments:")
    console.log(
      "  tenant-domain  Required. The Auth0 tenant domain to configure."
    )
    console.log("                 Must match your Auth0 CLI active tenant.")
    console.log("\nExample:")
    console.log("  node scripts/bootstrap.mjs my-tenant.us.auth0.com")
    console.log("\nPrerequisites:")
    console.log("  1. Login to Auth0 CLI: auth0 login")
    console.log("  2. Select your tenant: auth0 tenants use <tenant-domain>")
    console.log(
      "\nNote: Tenant name is required as a safety measure to prevent accidentally"
    )
    console.log("      configuring the wrong tenant.")
    process.exit(0)
  }

  const tenantName = args[0] // Required: tenant domain to verify against CLI

  // Step 1: Validation
  console.log("📋 Step 1: Pre-flight Checks")
  checkNodeVersion()
  await checkAuth0CLI()
  await validateAuth0Session()
  const domain = await validateTenant(tenantName)
  await preflightCliScopes()
  console.log("")

  // Feature: Full SaaStart Experience
  console.log("\n" + "=".repeat(80))
  console.log("Full SaaStart Experience")
  console.log(
    `Configuring both My Organization and My Account APIs for the complete SaaStart demo (organization management + user self-service MFA).`
  )
  console.log("=".repeat(80))
  console.log("")

  // Step 2: Discovery
  console.log("🔍 Step 2: Resource Discovery")
  const resources = await discoverExistingResources(domain)
  console.log("")

  // Step 3: Validate required scopes
  console.log("🔐 Step 3: Validating API Scopes")
  await validateRequiredScopes(resources, domain)
  console.log("")

  // Step 4: Build Change Plan (includes user prompts for actions)
  console.log("📝 Step 4: Analyzing Changes")
  const plan = await buildChangePlan(resources, domain)
  console.log("")

  // Step 5: Display Plan
  console.log("📝 Step 5: Display Plan")
  displayChangePlan(plan)

  // Check if there are any changes to apply
  const hasChanges = checkForChanges(plan)

  if (!hasChanges) {
    console.log(
      "✅ Bootstrap complete! Tenant is already properly configured.\n"
    )
    const writeEnv = await confirmWithUser(
      "Do you want to generate the .env.local file?"
    )
    if (writeEnv) {
      requireClientSecret(
        plan.clients.management.existing,
        MANAGEMENT_CLIENT_NAME
      )
      requireClientSecret(
        plan.clients.dashboard.existing,
        DASHBOARD_CLIENT_NAME
      )
      await writeEnvFile(
        domain,
        plan.clients.management.existing.client_id,
        plan.clients.management.existing.client_secret,
        plan.clients.dashboard.existing.client_id,
        plan.clients.dashboard.existing.client_secret,
        plan.resourceServer.existing.identifier,
        plan.roles.admin.existing.id,
        plan.roles.member.existing.id,
        plan.connection.existing.id
      )
    }
    process.exit(0)
  }

  // Step 6: User Confirmation
  console.log("📝 Step 6: User Confirmation")
  const confirmed = await confirmWithUser(
    "Do you want to proceed with these changes? (yes/no): "
  )
  if (!confirmed) {
    console.log("\n❌ Bootstrap cancelled by user.\n")
    process.exit(0)
  }
  console.log("")

  // Step 7: Apply Changes
  console.log("⚙️  Step 7: Applying Changes\n")

  // Same order as the steps below.
  const tracker = (applyTracker = createApplyTracker([
    plan.tenantConfig.settings,
    plan.tenantConfig.prompts,
    plan.tenantConfig.emailTemplates,
    plan.tenantConfig.mfaFactors,
    plan.branding,
    plan.connectionProfile,
    plan.userAttributeProfile,
    plan.clients.management,
    plan.clientGrants.management,
    plan.clients.dashboard,
    plan.resourceServer,
    plan.myAccountResourceServer,
    plan.clientGrants.myOrg,
    plan.clientGrants.myAccount,
    plan.connection,
    plan.roles.admin,
    plan.roles.member,
    plan.organizationTemplate,
    plan.actions.securityPolicies,
    plan.actions.addDefaultRole,
    plan.actions.addRoleToTokens,
    plan.actions.bindings,
  ]))

  // 7a. Tenant Configuration
  console.log("Configuring Tenant...")
  await tracker.run(plan.tenantConfig.settings, () =>
    applyTenantSettingsChanges(plan.tenantConfig.settings)
  )
  await tracker.run(plan.tenantConfig.prompts, () =>
    applyPromptSettingsChanges(plan.tenantConfig.prompts)
  )
  const emailTemplateResult = await tracker.run(
    plan.tenantConfig.emailTemplates,
    () => applyEmailTemplatesChanges(plan.tenantConfig.emailTemplates)
  )
  if (emailTemplateResult?.error) {
    tracker.warn(
      plan.tenantConfig.emailTemplates,
      `${emailTemplateResult.error.replace(/\.+$/, "")}. Auth0 only allows a custom resultUrl on enterprise tenants, which is the likely cause. Users who verify their email will not be redirected back to the app.`
    )
  }
  await tracker.run(plan.tenantConfig.mfaFactors, () =>
    applyMFAFactorsChanges(plan.tenantConfig.mfaFactors)
  )
  console.log("")

  // 7b. Branding
  console.log("Configuring Branding...")
  await tracker.run(plan.branding, () => applyBrandingChanges(plan.branding))
  console.log("")

  // 7c. Profiles (needed for Dashboard Client)
  console.log("Configuring Profiles...")
  const connectionProfile = await tracker.run(plan.connectionProfile, () =>
    applyConnectionProfileChanges(plan.connectionProfile)
  )
  const userAttributeProfile = await tracker.run(
    plan.userAttributeProfile,
    () => applyUserAttributeProfileChanges(plan.userAttributeProfile)
  )
  console.log("")

  // 7d. Management Client
  console.log("Configuring Management Client...")
  const managementClient = await tracker.run(
    plan.clients.management,
    async () => {
      const client = await applyManagementClientChanges(plan.clients.management)
      requireClientSecret(client, MANAGEMENT_CLIENT_NAME)
      return client
    }
  )
  await tracker.run(plan.clientGrants.management, () =>
    applyManagementClientGrantChanges(
      plan.clientGrants.management,
      domain,
      managementClient.client_id
    )
  )
  console.log("")

  // 7e. Dashboard Client (refresh-token policies + scopes for both APIs)
  console.log("Configuring Dashboard Client...")
  const dashboardClient = await tracker.run(
    plan.clients.dashboard,
    async () => {
      const client = await applyDashboardClientChanges(
        plan.clients.dashboard,
        connectionProfile.id,
        userAttributeProfile.id,
        domain,
        MYORG_API_SCOPES,
        plan.myAccountApiScopes
      )
      requireClientSecret(client, DASHBOARD_CLIENT_NAME)
      return client
    }
  )
  console.log("")

  // 7f. Resource Servers
  console.log("Configuring My Organization API...")
  const myOrgResourceServer = await tracker.run(plan.resourceServer, () =>
    applyMyOrgResourceServerChanges(plan.resourceServer, domain)
  )
  console.log("")

  console.log("Configuring My Account API...")
  await tracker.run(plan.myAccountResourceServer, () =>
    applyMyAccountResourceServerChanges(plan.myAccountResourceServer, domain)
  )
  console.log("")

  // 7g. Grant API access to Dashboard Client
  console.log("Configuring Client Grants...")
  await tracker.run(plan.clientGrants.myOrg, () =>
    applyMyOrgClientGrantChanges(
      plan.clientGrants.myOrg,
      domain,
      dashboardClient.client_id
    )
  )
  await tracker.run(plan.clientGrants.myAccount, () =>
    applyMyAccountClientGrantChanges(
      plan.clientGrants.myAccount,
      domain,
      dashboardClient.client_id
    )
  )
  console.log("")

  // 7h. Database Connection
  console.log("Configuring Database Connection...")
  const connection = await tracker.run(plan.connection, async () => {
    const created = await applyDatabaseConnectionChanges(
      plan.connection,
      managementClient.client_id,
      dashboardClient.client_id
    )
    if (!created?.id) {
      throw new Error(
        "The database connection has no ID, so DEFAULT_CONNECTION_ID can't be set. Check the connection in the dashboard and run the bootstrap again."
      )
    }
    return created
  })
  console.log("")

  // 7i. Roles
  console.log("Configuring Roles...")
  const adminRole = await tracker.run(plan.roles.admin, () =>
    applyAdminRoleChanges(plan.roles.admin)
  )
  const memberRole = await tracker.run(plan.roles.member, () =>
    applyMemberRoleChanges(plan.roles.member)
  )
  console.log("")

  // 7j. Default Organization Template (needs the admin role, both profiles and the dashboard client)
  console.log("Configuring Organization Template...")
  const templateResult = await tracker.run(plan.organizationTemplate, () =>
    applyOrganizationTemplateChanges(plan.organizationTemplate, {
      connectionProfileId: connectionProfile.id,
      userAttributeProfileId: userAttributeProfile.id,
      adminRoleId: adminRole.id,
      dashboardClientId: dashboardClient.client_id,
    })
  )
  if (templateResult.error) {
    tracker.softFail(
      plan.organizationTemplate,
      `${templateResult.error}. Creating organizations from My Account won't work until it is applied; fix the cause and re-run the bootstrap.`
    )
  }
  console.log("")

  // 7k. Actions
  console.log("Configuring Actions...")
  const securityPoliciesAction = await tracker.run(
    plan.actions.securityPolicies,
    () =>
      applySecurityPoliciesActionChanges(
        plan.actions.securityPolicies,
        dashboardClient.client_id
      )
  )
  const addDefaultRoleAction = await tracker.run(
    plan.actions.addDefaultRole,
    () =>
      applyAddDefaultRoleActionChanges(
        plan.actions.addDefaultRole,
        domain,
        managementClient.client_id,
        managementClient.client_secret,
        memberRole.id
      )
  )
  const addRoleToTokensAction = await tracker.run(
    plan.actions.addRoleToTokens,
    () => applyAddRoleToTokensActionChanges(plan.actions.addRoleToTokens)
  )
  console.log("")

  // 7l. Action Trigger Bindings
  console.log("Configuring Action Trigger Bindings...")
  await tracker.run(plan.actions.bindings, () =>
    applyActionTriggerBindingsChanges(
      plan.actions.bindings,
      addDefaultRoleAction,
      addRoleToTokensAction,
      securityPoliciesAction
    )
  )
  console.log("")

  // Step 8: Generate .env.local
  console.log("📝 Step 9: Generating .env.local file\n")
  await writeEnvFile(
    domain,
    managementClient.client_id,
    managementClient.client_secret,
    dashboardClient.client_id,
    dashboardClient.client_secret,
    myOrgResourceServer.identifier,
    adminRole.id,
    memberRole.id,
    connection.id
  )

  if (tracker.hasFailures()) {
    console.log("\n⚠️  Bootstrap finished, but some steps were not applied:")
    tracker.summaryLines().forEach((line) => console.log(line))
    console.log("")
    process.exit(1)
  }

  // Done!
  console.log("\n✅ Bootstrap complete!\n")
  if (tracker.hasWarnings()) {
    tracker.warningLines().forEach((line) => console.log(line))
    console.log("")
  }
  console.log("Next steps:")
  console.log("  1. Review the generated .env.local file")
  console.log("  2. Run 'npm run dev' to start the development server")
  console.log("  3. Navigate to http://localhost:3000\n")
}

/**
 * Check if there are any changes to apply.
 * @param {object} plan - The change plan
 * @returns {boolean} True if there are changes to apply
 */
function checkForChanges(plan) {
  return (
    plan.clients.management.action !== "skip" ||
    plan.clients.dashboard.action !== "skip" ||
    plan.clientGrants.management.action !== "skip" ||
    plan.clientGrants.myOrg.action !== "skip" ||
    plan.clientGrants.myAccount.action !== "skip" ||
    plan.connection.action !== "skip" ||
    plan.connectionProfile.action !== "skip" ||
    plan.userAttributeProfile.action !== "skip" ||
    plan.resourceServer.action !== "skip" ||
    plan.myAccountResourceServer.action !== "skip" ||
    plan.roles.admin.action !== "skip" ||
    plan.roles.member.action !== "skip" ||
    plan.organizationTemplate.action !== "skip" ||
    plan.actions.securityPolicies.action !== "skip" ||
    plan.actions.addDefaultRole.action !== "skip" ||
    plan.actions.addRoleToTokens.action !== "skip" ||
    plan.actions.bindings.action !== "skip" ||
    plan.tenantConfig.settings.action !== "skip" ||
    plan.tenantConfig.prompts.action !== "skip" ||
    plan.tenantConfig.emailTemplates.action !== "skip" ||
    plan.tenantConfig.mfaFactors.action !== "skip" ||
    plan.branding.action !== "skip"
  )
}

// Run the main function
main().catch((error) => {
  console.error("\n❌ Bootstrap failed:", error.message)
  const summary = applyTracker?.summaryLines() ?? []
  if (summary.length > 0) {
    console.error("")
    summary.forEach((line) => console.error(line))
    console.error(
      "\nRe-run the bootstrap to continue. Steps already applied are detected and skipped."
    )
  }
  process.exit(1)
})
