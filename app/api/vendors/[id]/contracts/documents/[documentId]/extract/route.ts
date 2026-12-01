
import { NextRequest, NextResponse } from "next/server"
import { randomUUID } from "node:crypto"

import { query } from "@/lib/db"

import {
  requireAuthenticatedProfile,
  isUnauthorizedError,
} from "@/lib/auth-server"

import {
  extractVendorContract,
} from "@/lib/vendor-contract-extraction"

export const runtime = "nodejs"

// This is a synchronous MVP endpoint.
// Your deployment must support the configured duration.
export const maxDuration = 300

type RouteContext = {
  params: Promise<{
    id: string
    documentId: string
  }>
}

type DocumentRow = {
  id: string
  contract_id: string
  file_name: string
  file_size: string | number
  s3_key: string
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(
  _request: NextRequest,
  context: RouteContext
) {
  let extractionId: string | null = null

  try {
    const auth = await requireAuthenticatedProfile()

    const organizationId = auth.profile.organization_id

    if (!auth.profile.is_active) {
      return NextResponse.json(
        { error: "Account is inactive" },
        { status: 403 }
      )
    }

    const {
      id: vendorId,
      documentId,
    } = await context.params

    if (
      !UUID_PATTERN.test(vendorId) ||
      !UUID_PATTERN.test(documentId)
    ) {
      return NextResponse.json(
        { error: "Invalid vendor or document ID" },
        { status: 400 }
      )
    }

    // Verify access to the document and contract.
    const documentResult = await query(
      `
      SELECT
        d.id,
        d.contract_id,
        d.file_name,
        d.file_size,
        d.s3_key
      FROM vendor_contract_documents d
      INNER JOIN vendor_contracts c
        ON c.id = d.contract_id
       AND c.organization_id = d.organization_id
       AND c.vendor_id = d.vendor_id
      INNER JOIN vendors v
        ON v.id = c.vendor_id
       AND v.organization_id = c.organization_id
      WHERE d.id = $1
        AND d.vendor_id = $2
        AND d.organization_id = $3
        AND d.upload_status = 'uploaded'
      LIMIT 1
      `,
      [documentId, vendorId, organizationId]
    )

    if (documentResult.rows.length === 0) {
      return NextResponse.json(
        {
          error:
            "Verified contract document not found",
        },
        { status: 404 }
      )
    }

    const document =
      documentResult.rows[0] as DocumentRow

    // Atomically claim this document for processing.
    // Do not launch duplicate active extraction jobs.
    extractionId = randomUUID()

    const claimResult = await query(
      `
      INSERT INTO vendor_contract_extractions (
        id,
        organization_id,
        document_id,
        status,
        processing_started_at
      )
      SELECT
        $1,
        $2,
        $3,
        'processing',
        NOW()
      WHERE NOT EXISTS (
        SELECT 1
        FROM vendor_contract_extractions
        WHERE document_id = $3
          AND status IN (
            'pending',
            'processing',
            'review_required',
            'approved'
          )
      )
      ON CONFLICT DO NOTHING
      RETURNING id
      `,
      [
        extractionId,
        organizationId,
        documentId,
      ]
    )

    if (claimResult.rows.length === 0) {
      return NextResponse.json(
        {
          error:
            "This document already has an active or completed extraction",
        },
        { status: 409 }
      )
    }

    // Run AI extraction.
    const result = await extractVendorContract({
      s3Key: document.s3_key,
      filename: document.file_name,
      expectedSize: Number(document.file_size),
    })

    // Store the proposed extraction.
    // The existing contract is not modified.
    await query(
      `
      UPDATE vendor_contract_extractions
      SET
        status = 'review_required',
        model_name = $1,
        extracted_data = $2::jsonb,
        warnings = $3::jsonb,
        processing_completed_at = NOW(),
        updated_at = NOW(),
        error_message = NULL
      WHERE id = $4
        AND organization_id = $5
        AND status = 'processing'
      `,
      [
        result.model,
        JSON.stringify(result.data),
        JSON.stringify(result.data.warnings),
        extractionId,
        organizationId,
      ]
    )

    return NextResponse.json({
      success: true,
      extractionId,
      documentId,
      contractId: document.contract_id,
      status: "review_required",
      extracted: result.data,
    })
  } catch (error) {
    if (extractionId) {
      try {
        await query(
          `
          UPDATE vendor_contract_extractions
          SET
            status = 'failed',
            error_message =
              'Contract extraction failed',
            processing_completed_at = NOW(),
            updated_at = NOW()
          WHERE id = $1
            AND status = 'processing'
          `,
          [extractionId]
        )
      } catch (updateError) {
        console.error(
          "Failed to record extraction failure:",
          updateError
        )
      }
    }

    if (isUnauthorizedError(error)) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401 }
      )
    }

    console.error(
      "Contract extraction error:",
      error
    )

    return NextResponse.json(
      {
        error:
          "Contract extraction failed. Please try again.",
      },
      { status: 500 }
    )
  }
}
