
import { NextRequest, NextResponse } from "next/server"
import { CognitoJwtVerifier } from "aws-jwt-verify"

const verifier = CognitoJwtVerifier.create({
  userPoolId: process.env.COGNITO_USER_POOL_ID!,
  tokenUse: "access",
  clientId: process.env.COGNITO_CLIENT_ID!,
})

const PUBLIC_ROUTES = [
  "/auth/login",
  "/auth/signup",
  "/auth/confirm",
  "/auth/mfa",
]

function unauthorizedResponse(request: NextRequest) {
  const { pathname } = request.nextUrl

  // API requests must return JSON, not an HTML redirect.
  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: "Unauthorized. Please sign in again." },
      { status: 401 }
    )
  }

  // Regular application pages can redirect.
  return NextResponse.redirect(
    new URL("/auth/login", request.url)
  )
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Allow public authentication pages.
  if (
    PUBLIC_ROUTES.some(
      (route) =>
        pathname === route ||
        pathname.startsWith(`${route}/`)
    )
  ) {
    return NextResponse.next()
  }

  // Read Cognito access token.
  const accessToken =
    request.cookies.get("accessToken")?.value ??
    request.cookies.get("access_token")?.value

  if (!accessToken) {
    return unauthorizedResponse(request)
  }

  try {
    // Verify existing access token.
    await verifier.verify(accessToken)

    return NextResponse.next()
  } catch {
    // Attempt silent refresh when the token is invalid.
    try {
      const refreshResponse = await fetch(
        new URL("/api/auth/refresh", request.url),
        {
          method: "POST",
          headers: {
            cookie: request.headers.get("cookie") || "",
          },
          cache: "no-store",
        }
      )

      if (refreshResponse.ok) {
        const refreshedCookies =
          refreshResponse.headers.getSetCookie()

        // Apply refreshed cookies to the downstream
        // request so server-side auth can see them.
        const requestHeaders = new Headers(
          request.headers
        )

        const cookieValues = new Map<string, string>()

        const originalCookies =
          request.headers.get("cookie") || ""

        for (const part of originalCookies.split(";")) {
          const separator = part.indexOf("=")

          if (separator < 0) continue

          const name = part.slice(0, separator).trim()
          const value = part.slice(separator + 1).trim()

          if (name) {
            cookieValues.set(name, value)
          }
        }

        for (const setCookie of refreshedCookies) {
          const cookiePair = setCookie.split(";")[0]
          const separator = cookiePair.indexOf("=")

          if (separator < 0) continue

          const name = cookiePair
            .slice(0, separator)
            .trim()

          const value = cookiePair
            .slice(separator + 1)
            .trim()

          if (name) {
            cookieValues.set(name, value)
          }
        }

        // Require a refreshed access token.
        const refreshedAccessToken =
          cookieValues.get("accessToken") ??
          cookieValues.get("access_token")

        if (refreshedAccessToken) {
          await verifier.verify(refreshedAccessToken)

          requestHeaders.set(
            "cookie",
            [...cookieValues.entries()]
              .map(([name, value]) => `${name}=${value}`)
              .join("; ")
          )

          const response = NextResponse.next({
            request: {
              headers: requestHeaders,
            },
          })

          for (const cookie of refreshedCookies) {
            response.headers.append(
              "Set-Cookie",
              cookie
            )
          }

          return response
        }
      }
    } catch (refreshError) {
      console.error(
        "Authentication refresh failed:",
        refreshError
      )
    }

    return unauthorizedResponse(request)
  }
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|api/auth|.*\\.(?:png|jpg|jpeg|svg|gif|webp|ico)$).*)",
  ],
}
