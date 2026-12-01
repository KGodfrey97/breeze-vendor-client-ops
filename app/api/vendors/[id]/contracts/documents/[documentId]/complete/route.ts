
import { NextRequest, NextResponse } from "next/server"

import { query } from "@/lib/db"

import {
  requireAuthenticatedProfile,
  isUnauthorizedError,
} from "@/lib/auth-server"

import {
  getVendorContractMetadata,
  VENDOR_CONTRACT_MAX_FILE_SIZE,
} from "@/lib/s3"

export const runtime = "nodejs"

type RouteContext = {
  params: Promise<{
    id: string
    documentId: string
  }>
}

type ContractDocumentRow = {
  id: string
  contract_id: string
  vendor_id: string
  organization_id: string
  file_name: string
  file_type: string
  file_size: string | number | null
  s3_key: string
  upload_status: string
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(
  _request: NextRequest,
  context: RouteContext
) {
  try {
    // 1. Authenticate user
    const auth = await requireAuthenticatedProfile()

    const organizationId = auth.profile.organization_id

    if (!auth.profile.is_active) {
      return NextResponse.json(
        { error: "Account is inactive" },
        { status: 403 }
      )
    }

    // 2. Validate route parameters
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

    // 3. Get document and verify organization ownership
    const documentResult = await query(
      `
      SELECT
        d.id,
        d.contract_id,
        d.vendor_id,
        d.organization_id,
        d.file_name,
        d.file_type,
        d.file_size,
        d.s3_key,
        d.upload_status
      FROM vendor_contract_documents d
      INNER JOIN vendor_contracts c
        ON c.id = d.contract_id
        AND c.vendor_id = d.vendor_id
        AND c.organization_id = d.organization_id
      INNER JOIN vendors v
        ON v.id = c.vendor_id
        AND v.organization_id = c.organization_id
      WHERE d.id = $1
        AND d.vendor_id = $2
        AND d.organization_id = $3
      LIMIT 1
      `,
      [documentId, vendorId, organizationId]
    )

    if (documentResult.rows.length === 0) {
      return NextResponse.json(
        { error: "Contract document not found" },
        { status: 404 }
      )
    }

    const document =
      documentResult.rows[0] as ContractDocumentRow

    // 4. Handle already completed uploads
    if (document.upload_status === "uploaded") {
      return NextResponse.json({
        success: true,
        documentId: document.id,
        contractId: document.contract_id,
        status: "uploaded",
        message: "Contract document already verified",
      })
    }

    if (document.upload_status !== "pending") {
      return NextResponse.json(
        {
          error: "Document is not pending upload",
          status: document.upload_status,
        },
        { status: 409 }
      )
    }

    // 5. Check S3 object metadata
    let metadata

    try {
      metadata = await getVendorContractMetadata(
        document.s3_key
      )
    } catch (error) {
      const s3Error = error as {
        name?: string
        $metadata?: {
          httpStatusCode?: number
        }
      }

      if (
        s3Error.name === "NotFound" ||
        s3Error.name === "NoSuchKey" ||
        s3Error.$metadata?.httpStatusCode === 404
      ) {
        return NextResponse.json(
          {
            error: "File has not been uploaded to S3",
          },
          { status: 409 }
        )
      }

      throw error
    }

    // 6. Validate uploaded file size
    const uploadedSize = metadata.ContentLength
    const expectedSize = Number(document.file_size)

    if (
      !Number.isSafeInteger(uploadedSize) ||
      uploadedSize <= 0 ||
      uploadedSize > VENDOR_CONTRACT_MAX_FILE_SIZE ||
      !Number.isSafeInteger(expectedSize) ||
      uploadedSize !== expectedSize
    ) {
      return NextResponse.json(
        {
          error:
            "Uploaded file size does not match the expected size",
        },
        { status: 409 }
      )
    }

    // 7. Validate declared content type
    const actualContentType =
      metadata.ContentType?.toLowerCase()

    const expectedContentType =
      document.file_type.toLowerCase()

    if (actualContentType !== expectedContentType) {
      return NextResponse.json(
        {
          error:
            "Uploaded file content type does not match",
        },
        { status: 409 }
      )
    }

    // 8. Mark document as uploaded
    // Only pending records can transition to uploaded.
    const updateResult = await query(
      `
      UPDATE vendor_contract_documents
      SET
        upload_status = 'uploaded',
        updated_at = NOW()
      WHERE id = $1
        AND organization_id = $2
        AND vendor_id = $3
        AND upload_status = 'pending'
      RETURNING
        id,
        contract_id,
        upload_status
      `,
      [
        documentId,
        organizationId,
        vendorId,
      ]
    )

    if (updateResult.rows.length === 0) {
      return NextResponse.json(
        {
          error:
            "Document status changed during verification",
        },
        { status: 409 }
      )
    }

    const updatedDocument = updateResult.rows[0]

    // 9. Return success
    return NextResponse.json({
      success: true,
      documentId: updatedDocument.id,
      contractId: updatedDocument.contract_id,
      status: updatedDocument.upload_status,
      fileName: document.file_name,
      fileSize: uploadedSize,
      contentType: actualContentType,
      message: "Contract document verified successfully",
    })
  } catch (error) {
    if (isUnauthorizedError(error)) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401 }
      )
    }

    console.error(
      "Vendor contract upload completion error:",
      error
    )

    return NextResponse.json(
      {
        error: "Failed to verify contract document upload",
      },
      { status: 500 }
    )
  }
}
