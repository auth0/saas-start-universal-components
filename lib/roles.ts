import type { User } from "@auth0/nextjs-auth0/types"

const ROLES_CLAIM_KEY = `${process.env.CUSTOM_CLAIMS_NAMESPACE}/roles`

export const roles = {
  member: process.env.AUTH0_MEMBER_ROLE_ID,
  admin: process.env.AUTH0_ADMIN_ROLE_ID,
}

export type Role = keyof typeof roles

// Auth0-managed system role
const SUPER_ADMIN_ROLE_NAME = "Organization Super Admin"

export function getRole(user: User) {
  const userRoles = user[ROLES_CLAIM_KEY] as string[] | undefined

  // admin and Organization Super Admin both get admin access
  if (
    userRoles?.includes("admin") ||
    userRoles?.includes(SUPER_ADMIN_ROLE_NAME)
  ) {
    return "admin"
  }

  // if no role is assigned, set them to the default member role
  return userRoles?.[0] ?? "member"
}
