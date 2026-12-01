
import { NextRequest, NextResponse } from "next/server"

import { query } from "@/lib/db"

import {
  requireAuthenticatedProfile,
  isUnauthorizedError,
} from "@/lib/auth-server"

export const runtime = "nodejs"

type RouteContext = {
  params: Promise<{
    id: string
    extractionId: string
  }>
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(
  _request: NextRequest,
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

    const {
      id: vendorId,
      extractionId,
    } = await context.params

    if (
      !UUID_PATTERN.test(vendorId) ||
      !UUID_PATTERN.test(extractionId)
    ) {
      return NextResponse.json(
        { error: "Invalid vendor or extraction ID" },
        { status: 400 }
      )
    }

    const result = await query(
      `
      SELECT
        e.id,
        e.status,
        e.model_name,
        e.schema_version,
        e.extracted_data,
        e.reviewed_data,
        e.draft_updated_at,
        e.warnings,
        e.error_message,
        e.created_at,
        e.processing_completed_at,
        e.reviewed_at,
        d.id AS document_id,
        d.contract_id,
        d.file_name,
        d.document_type
      FROM vendor_contract_extractions e
      INNER JOIN vendor_contract_documents d
        ON d.id = e.document_id
       AND d.organization_id = e.organization_id
      INNER JOIN vendor_contracts c
        ON c.id = d.contract_id
       AND c.vendor_id = d.vendor_id
       AND c.organization_id = d.organization_id
      INNER JOIN vendors v
        ON v.id = c.vendor_id
       AND v.organization_id = c.organization_id
      WHERE e.id = $1
        AND d.vendor_id = $2
        AND e.organization_id = $3
        AND d.upload_status = 'uploaded'
      LIMIT 1
      `,
      [
        extractionId,
        vendorId,
        organizationId,
      ]
    )

    if (result.rows.length === 0) {
      return NextResponse.json(
        { error: "Contract extraction not found" },
        { status: 404 }
      )
    }

    return NextResponse.json({
      extraction: result.rows[0],
    })
  } catch (error) {
    if (isUnauthorizedError(error)) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401 }
      )
    }

    console.error(
      "Get contract extraction error:",
      error
    )

    return NextResponse.json(
      { error: "Failed to load contract extraction" },
      { status: 500 }
    )
  }
}




import {
  contractReviewSchema,
} from "@/lib/vendor-contract-review-schema"

// Add this import near your other imports.
// Then add the PATCH function below your GET handler.

export async function PATCH(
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

    const { id: vendorId, extractionId } =
      await context.params

    if (
      !UUID_PATTERN.test(vendorId) ||
      !UUID_PATTERN.test(extractionId)
    ) {
      return NextResponse.json(
        { error: "Invalid vendor or extraction ID" },
        { status: 400 }
      )
    }

    const body = await request.json().catch(() => null)

    // The review component sends the full edited
    // extraction as { reviewedData: ... }.
    const parsed = contractReviewSchema.safeParse(
      body?.reviewedData
    )

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid contract review data",
          details: parsed.error.issues.slice(0, 10),
        },
        { status: 400 }
      )
    }

    // Update only a draft belonging to the current
    // organization and vendor.
    const result = await query(
      `
      UPDATE vendor_contract_extractions e
      SET
        reviewed_data = $1::jsonb,
        draft_updated_at = NOW(),
        updated_at = NOW()
      FROM vendor_contract_documents d,
           vendor_contracts c,
           vendors v
      WHERE e.id = $2
        AND e.organization_id = $3
        AND e.status = 'review_required'
        AND d.id = e.document_id
        AND d.organization_id = e.organization_id
        AND c.id = d.contract_id
        AND c.vendor_id = d.vendor_id
        AND c.organization_id = d.organization_id
        AND v.id = c.vendor_id
        AND v.organization_id = c.organization_id
        AND v.id = $4
      RETURNING
        e.id,
        e.status,
        e.draft_updated_at
      `,
      [
        JSON.stringify(parsed.data),
        extractionId,
        organizationId,
        vendorId,
      ]
    )

    if (result.rows.length === 0) {
      return NextResponse.json(
        {
          error:
            "Review draft not found or no longer editable",
        },
        { status: 404 }
      )
    }

    return NextResponse.json({
      success: true,
      extraction: result.rows[0],
    })
  } catch (error) {
    if (isUnauthorizedError(error)) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401 }
      )
    }

    console.error(
      "Save contract review draft error:",
      error
    )

    return NextResponse.json(
      { error: "Failed to save contract review draft" },
      { status: 500 }
    )
  }
}
