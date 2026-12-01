
import { NextRequest, NextResponse } from "next/server"

import { query } from "@/lib/db"

import {
  requireAuthenticatedProfile,
  isUnauthorizedError,
} from "@/lib/auth-server"

import {
  getVendorContractFileType,
  VENDOR_CONTRACT_MAX_FILE_SIZE,
} from "@/lib/s3"

export const runtime = "nodejs"

type RouteContext = {
  params: Promise<{ id: string }>
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(
  request: NextRequest,
  context: RouteContext
) {
  try {
    const auth = await requireAuthenticatedProfile()

    if (!auth.profile.is_active) {
      return NextResponse.json(
        { error: "Account is inactive" },
        { status: 403 }
      )
    }

    const organizationId = auth.profile.organization_id
    const userId = auth.profile.id

    const { id: vendorId } = await context.params

    if (!UUID_PATTERN.test(vendorId)) {
      return NextResponse.json(
        { error: "Invalid vendor ID" },
        { status: 400 }
      )
    }

    const body = await request.json().catch(() => null)

    const filename = body?.filename
    const fileSize = body?.fileSize

    if (
      typeof filename !== "string" ||
      !filename.trim() ||
      filename.length > 255 ||
      !Number.isSafeInteger(fileSize) ||
      fileSize <= 0 ||
      fileSize > VENDOR_CONTRACT_MAX_FILE_SIZE ||
      !getVendorContractFileType(filename)
    ) {
      return NextResponse.json(
        { error: "Invalid contract file" },
        { status: 400 }
      )
    }

    // Remove path characters and extension.
    // The name is temporary until AI extraction
    // is reviewed and approved.
    const baseName = filename
      .replace(/\\/g, "/")
      .split("/")
      .pop()!
      .replace(/\.(pdf|docx)$/i, "")
      .replace(/[\u0000-\u001f]/g, "")
      .trim()
      .slice(0, 200)

    const draftName =
      `AI Upload - ${baseName || "Untitled Contract"}`

    // Insert only if vendor belongs to organization.
    // No active contract values are populated.
    const result = await query(
      `
      INSERT INTO vendor_contracts (
        organization_id,
        vendor_id,
        name,
        status,
        auto_renews,
        created_by,
        updated_by
      )
      SELECT
        $1,
        v.id,
        $3,
        'draft',
        FALSE,
        $4,
        $4
      FROM vendors v
      WHERE v.id = $2
        AND v.organization_id = $1
      RETURNING id, name, status
      `,
      [
        organizationId,
        vendorId,
        draftName,
        userId,
      ]
    )

    if (result.rows.length === 0) {
      return NextResponse.json(
        { error: "Vendor not found" },
        { status: 404 }
      )
    }

    return NextResponse.json(
      {
        success: true,
        contract: result.rows[0],
        contractId: result.rows[0].id,
      },
      { status: 201 }
    )
  } catch (error) {
    if (isUnauthorizedError(error)) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401 }
      )
    }

    console.error(
      "Create AI contract draft error:",
      error
    )

    return NextResponse.json(
      { error: "Failed to create AI contract draft" },
      { status: 500 }
    )
  }
}
