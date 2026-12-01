
import { NextRequest, NextResponse } from "next/server"
import { randomUUID } from "node:crypto"

import { query } from "@/lib/db"
import {
  requireAuthenticatedProfile,
  isUnauthorizedError,
} from "@/lib/auth-server"

import {
  createVendorContractUploadUrl,
  generateVendorContractKey,
  getVendorContractFileType,
  VENDOR_CONTRACT_MAX_FILE_SIZE,
  VENDOR_CONTRACT_UPLOAD_EXPIRY,
} from "@/lib/s3"

export const runtime = "nodejs"

type RouteContext = {
  params: Promise<{ id: string }>
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const DOCUMENT_TYPES = [
  "contract",
  "amendment",
  "fee_schedule",
  "other",
]

export async function POST(
  request: NextRequest,
  context: RouteContext
) {
  try {
    const auth = await requireAuthenticatedProfile()
    const organizationId = auth.profile.organization_id
    const userId = auth.profile.id

    if (!auth.profile.is_active) {
      return NextResponse.json(
        { error: "Account is inactive" },
        { status: 403 }
      )
    }

    const { id: vendorId } = await context.params

    const body = await request.json().catch(() => null)

    const {
      contractId,
      filename,
      fileSize,
      documentType = "contract",
    } = body ?? {}

    if (
      !UUID_PATTERN.test(vendorId) ||
      typeof contractId !== "string" ||
      !UUID_PATTERN.test(contractId) ||
      typeof filename !== "string" ||
      !filename.trim() ||
      filename.length > 255 ||
      !Number.isSafeInteger(fileSize) ||
      fileSize <= 0 ||
      fileSize > VENDOR_CONTRACT_MAX_FILE_SIZE ||
      !DOCUMENT_TYPES.includes(documentType)
    ) {
      return NextResponse.json(
        { error: "Invalid contract upload information" },
        { status: 400 }
      )
    }

    const contentType = getVendorContractFileType(filename)

    if (!contentType) {
      return NextResponse.json(
        { error: "Only PDF and DOCX files are supported" },
        { status: 400 }
      )
    }

    // Ensure the contract belongs to this vendor
    // and the authenticated organization.
    const contractResult = await query(
      `
      SELECT c.id
      FROM vendor_contracts c
      INNER JOIN vendors v
        ON v.id = c.vendor_id
       AND v.organization_id = c.organization_id
      WHERE c.id = $1
        AND c.vendor_id = $2
        AND c.organization_id = $3
      LIMIT 1
      `,
      [contractId, vendorId, organizationId]
    )

    if (contractResult.rows.length === 0) {
      return NextResponse.json(
        { error: "Contract not found" },
        { status: 404 }
      )
    }

    const documentId = randomUUID()

    const s3Key = generateVendorContractKey({
      organizationId,
      vendorId,
      contractId,
      documentId,
      filename,
    })

    // Prepare S3 upload before inserting pending record.
    const uploadUrl = await createVendorContractUploadUrl(
      s3Key,
      contentType
    )

    await query(
      `
      INSERT INTO vendor_contract_documents (
        id,
        organization_id,
        vendor_id,
        contract_id,
        file_name,
        file_type,
        file_size,
        s3_key,
        document_type,
        version_number,
        upload_status,
        uploaded_by
      )
      VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, 1, 'pending', $10
      )
      `,
      [
        documentId,
        organizationId,
        vendorId,
        contractId,
        filename,
        contentType,
        fileSize,
        s3Key,
        documentType,
        userId,
      ]
    )

    return NextResponse.json({
      documentId,
      contractId,
      uploadUrl,
      contentType,
      expiresIn: VENDOR_CONTRACT_UPLOAD_EXPIRY,
    })
  } catch (error) {
    if (isUnauthorizedError(error)) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401 }
      )
    }

    console.error(
      "Vendor contract upload URL error:",
      error
    )

    return NextResponse.json(
      { error: "Failed to prepare contract upload" },
      { status: 500 }
    )
  }
}
