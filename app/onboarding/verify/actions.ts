"use server"

import { redirect } from "next/navigation"

import { managementClient, onboardingClient } from "@/lib/auth0"

/**
 * Continue to account creation once the user's e-mail is verified. Auth0 only sends
 * users back to the app after verifying when the verify_email template has a
 * `resultUrl`, which some tenants do not allow, so the user can ask from here instead.
 */
export async function continueAfterVerification() {
  const session = await onboardingClient.getSession()

  if (!session) {
    return redirect("/onboarding/signup")
  }

  let emailVerified: boolean

  try {
    // read `email_verified` from Auth0 so it is not stale, as in the create layout
    const { token } = await onboardingClient.getAccessToken()
    const response = await fetch(
      new URL("/userinfo", `https://${process.env.NEXT_PUBLIC_AUTH0_DOMAIN}`),
      { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }
    )

    if (!response.ok) {
      throw new Error(`/userinfo responded with ${response.status}`)
    }

    emailVerified = Boolean((await response.json()).email_verified)
  } catch (error) {
    console.error("failed to check the e-mail verification status", error)
    return {
      error: "Failed to check your verification status. Please try again.",
    }
  }

  if (!emailVerified) {
    return {
      error:
        "Your e-mail is not verified yet. Open the link in the e-mail we sent you, then try again.",
    }
  }

  return redirect("/onboarding/create")
}

export async function resendVerificationEmail() {
  const session = await onboardingClient.getSession()

  if (!session) {
    return redirect("/onboarding/signup")
  }

  try {
    await managementClient.jobs.verifyEmail({
      user_id: session.user.sub,
    })

    return {}
  } catch (error) {
    console.error("failed to resend verification e-mail", error)
    return {
      error: "Failed to resend verification e-mail.",
    }
  }
}
