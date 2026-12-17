"use client"

import React from "react"
// import "@auth0/universal-components-react/styles"
import { Auth0ComponentProvider } from "@auth0/universal-components-react/rwa"
import { useTheme } from "next-themes"

interface ClientProviderProps {
  children: React.ReactNode
}

export function ClientProvider({ children }: ClientProviderProps) {
  const { resolvedTheme } = useTheme()
  return (
    <Auth0ComponentProvider
      mode="proxy"
      proxyConfig={{
        baseUrl: "/",
      }}
      domain={process.env.NEXT_PUBLIC_AUTH0_DOMAIN}
      themeSettings={{
        mode: resolvedTheme === "dark" ? "dark" : "light",
        theme: "default",
        variables: {
          light: { "--auth0-ring": "hsl(0 0% 4% / 0.2)" },
          dark: { "--auth0-ring": "hsl(0 0% 83.1% / 0.2)" },
        },
      }}
    >
      {children}
    </Auth0ComponentProvider>
  )
}
