
import { NextRequest, NextResponse } from "next/server"
import { randomUUID } from "node:crypto"

import { query } from "@/lib/db"

import {
  requireAuthenticatedProfile,
  isUnauthorizedError,
} from "@/lib/auth-server"

import {
  contractReviewSchema,
} from "@/lib/vendor-contract-review-schema"

export const runtime = "nodejs"

type RouteContext = {
  params: Promise<{
    id: string
    extractionId: string
  }>
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const decimal = (value: string | null) =>
  value === null ? null : Number(value)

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

    const { id: vendorId, extractionId } =
      await context.params

    const organizationId = auth.profile.organization_id
    const userId = auth.profile.id

    if (!UUID.test(vendorId) || !UUID.test(extractionId)) {
      return NextResponse.json(
        { error: "Invalid vendor or extraction ID" },
        { status: 400 }
      )
    }

    const body = await request.json().catch(() => null)

    if (body?.confirm !== true) {
      return NextResponse.json(
        { error: "Approval confirmation required" },
        { status: 400 }
      )
    }

    // Load the previously saved review draft.
    // Never approve arbitrary unsaved client data.
    const extractionResult = await query(
      `
      SELECT
        e.id,
        e.status,
        e.reviewed_data,
        d.id AS document_id,
        d.contract_id
      FROM vendor_contract_extractions e
      JOIN vendor_contract_documents d
        ON d.id = e.document_id
       AND d.organization_id = e.organization_id
      JOIN vendor_contracts c
        ON c.id = d.contract_id
       AND c.vendor_id = d.vendor_id
       AND c.organization_id = d.organization_id
      WHERE e.id = $1
        AND e.organization_id = $2
        AND d.vendor_id = $3
        AND d.upload_status = 'uploaded'
        AND d.document_type = 'contract'
        AND c.status = 'draft'
        AND e.status = 'review_required'
      LIMIT 1
      `,
      [extractionId, organizationId, vendorId]
    )

    if (extractionResult.rows.length === 0) {
      return NextResponse.json(
        {
          error:
            "Review is not available for approval",
        },
        { status: 409 }
      )
    }

    const extraction = extractionResult.rows[0]

    if (!extraction.reviewed_data) {
      return NextResponse.json(
        {
          error:
            "Save the contract review draft before approving",
        },
        { status: 400 }
      )
    }

    const parsed = contractReviewSchema.safeParse(
      extraction.reviewed_data
    )

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Reviewed contract data is invalid",
          details: parsed.error.issues.slice(0, 10),
        },
        { status: 400 }
      )
    }

    const data = parsed.data
    const contract = data.contract

    // Validate required contract information.
    if (!contract.name?.trim()) {
      return NextResponse.json(
        { error: "Contract name is required" },
        { status: 400 }
      )
    }

    if (
      contract.start_date &&
      contract.end_date &&
      contract.end_date < contract.start_date
    ) {
      return NextResponse.json(
        { error: "End date cannot precede start date" },
        { status: 400 }
      )
    }

    // Names must be unique for this initial
    // approval implementation.
    const names = data.fees.map((f) =>
      f.name.trim().toLowerCase()
    )

    if (new Set(names).size !== names.length) {
      return NextResponse.json(
        { error: "Fee names must be unique" },
        { status: 400 }
      )
    }

    // Validate pricing-tier relationships.
    for (const fee of data.fees) {
      if (
        (fee.fee_type === "tiered" ||
          fee.fee_type === "volume") &&
        fee.tiers.length === 0
      ) {
        return NextResponse.json(
          {
            error:
              `${fee.name}: Pricing tiers are required`,
          },
          { status: 400 }
        )
      }

      const sorted = [...fee.tiers].sort(
        (a, b) => a.tier_order - b.tier_order
      )

      for (let i = 0; i < sorted.length; i++) {
        const tier = sorted[i]

        if (tier.tier_order !== i + 1) {
          return NextResponse.json(
            {
              error:
                `${fee.name}: Tier order must be sequential`,
            },
            { status: 400 }
          )
        }

        if (tier.min_quantity === null) {
          return NextResponse.json(
            {
              error:
                `${fee.name}: Each tier needs a lower bound`,
            },
            { status: 400 }
          )
        }

        if (
          tier.max_quantity !== null &&
          decimal(tier.max_quantity)! <=
            decimal(tier.min_quantity)!
        ) {
          return NextResponse.json(
            {
              error:
                `${fee.name}: Invalid tier boundaries`,
            },
            { status: 400 }
          )
        }

        if (i > 0) {
          const previous = sorted[i - 1]

          if (
            previous.max_quantity === null ||
            previous.max_quantity !== tier.min_quantity
          ) {
            return NextResponse.json(
              {
                error:
                  `${fee.name}: Tiers must be contiguous`,
              },
              { status: 400 }
            )
          }
        }
      }
    }

    // Prepare fee IDs in advance so fee tiers
    // can reference them in the same SQL statement.
    const fees = data.fees.map((fee) => {
      const { tiers, ...fields } = fee

      return {
        id: randomUUID(),
        ...fields,
        currency: (fee.currency || "USD").toUpperCase(),
      }
    })

    const tiers = data.fees.flatMap(
      (fee, index) =>
        fee.tiers.map((tier) => ({
          fee_id: fees[index].id,
          ...tier,
        }))
    )

    // A single SQL statement ensures atomicity.
    // The final status update only succeeds while
    // the extraction remains review_required.
    const result = await query(
      `
      WITH approved AS (
        UPDATE vendor_contract_extractions e
        SET
          status = 'approved',
          reviewed_by = $4,
          reviewed_at = NOW(),
          updated_at = NOW()
        FROM vendor_contract_documents d
        JOIN vendor_contracts c
          ON c.id = d.contract_id
         AND c.vendor_id = d.vendor_id
         AND c.organization_id = d.organization_id
        WHERE e.id = $1
          AND e.organization_id = $2
          AND e.status = 'review_required'
          AND e.reviewed_data = $5::jsonb
          AND d.id = e.document_id
          AND d.organization_id = e.organization_id
          AND d.vendor_id = $3
          AND d.upload_status = 'uploaded'
          AND d.document_type = 'contract'
          AND c.status = 'draft'
          AND NOT EXISTS (
            SELECT 1
            FROM vendor_contract_fees f
            WHERE f.contract_id = c.id
          )
          AND NOT EXISTS (
            SELECT 1
            FROM vendor_contract_extractions prior
            JOIN vendor_contract_documents pd
              ON pd.id = prior.document_id
            WHERE pd.contract_id = c.id
              AND prior.status = 'approved'
          )
        RETURNING
          e.id,
          e.document_id,
          c.id AS contract_id
      ),

      updated_contract AS (
        UPDATE vendor_contracts c
        SET
          name = $6,
          contract_type = $7,
          start_date = $8,
          end_date = $9,
          renewal_date = $10,
          auto_renews = $11,
          notice_period_days = $12,
          annual_value = $13,
          total_contract_value = $14,
          fee_structure = $15,
          notes = $16,
          updated_by = $4,
          updated_at = NOW()
        FROM approved a
        WHERE c.id = a.contract_id
          AND c.organization_id = $2
          AND c.vendor_id = $3
        RETURNING c.id
      ),

      inserted_fees AS (
        INSERT INTO vendor_contract_fees (
          id,
          organization_id,
          contract_id,
          source_document_id,
          extraction_id,
          name,
          description,
          fee_type,
          pricing_model,
          currency,
          amount,
          rate,
          unit_name,
          calculation_basis,
          billing_frequency,
          minimum_amount,
          maximum_amount,
          effective_date,
          end_date,
          calculation_notes,
          source_page,
          source_reference,
          source_excerpt,
          is_active
        )
        SELECT
          f.id,
          $2,
          c.id,
          a.document_id,
          a.id,
          f.name,
          f.description,
          f.fee_type,
          f.pricing_model,
          f.currency,
          f.amount,
          f.rate,
          f.unit_name,
          f.calculation_basis,
          f.billing_frequency,
          f.minimum_amount,
          f.maximum_amount,
          f.effective_date,
          f.end_date,
          f.calculation_notes,
          f.source_page,
          f.source_reference,
          f.source_excerpt,
          TRUE
        FROM updated_contract c
        JOIN approved a
          ON a.contract_id = c.id
        CROSS JOIN jsonb_to_recordset($17::jsonb)
        AS f(
          id uuid,
          name text,
          description text,
          fee_type text,
          pricing_model text,
          currency text,
          amount numeric,
          rate numeric,
          unit_name text,
          calculation_basis text,
          billing_frequency text,
          minimum_amount numeric,
          maximum_amount numeric,
          effective_date date,
          end_date date,
          calculation_notes text,
          source_page integer,
          source_reference text,
          source_excerpt text
        )
        RETURNING id
      ),

      inserted_tiers AS (
        INSERT INTO vendor_contract_fee_tiers (
          fee_id,
          tier_order,
          min_quantity,
          max_quantity,
          unit_amount,
          percentage_rate,
          flat_amount,
          description
        )
        SELECT
          t.fee_id,
          t.tier_order,
          t.min_quantity,
          t.max_quantity,
          t.unit_amount,
          t.percentage_rate,
          t.flat_amount,
          t.description
        FROM jsonb_to_recordset($18::jsonb)
        AS t(
          fee_id uuid,
          tier_order integer,
          min_quantity numeric,
          max_quantity numeric,
          unit_amount numeric,
          percentage_rate numeric,
          flat_amount numeric,
          description text
        )
        JOIN inserted_fees f
          ON f.id = t.fee_id
        RETURNING id
      )

      SELECT
        a.id AS extraction_id,
        c.id AS contract_id,
        (SELECT COUNT(*) FROM inserted_fees)
          AS fees_saved,
        (SELECT COUNT(*) FROM inserted_tiers)
          AS tiers_saved
      FROM approved a
      JOIN updated_contract c
        ON c.id = a.contract_id
      `,
      [
        extractionId,
        organizationId,
        vendorId,
        userId,
        JSON.stringify(data),
        contract.name.trim(),
        contract.contract_type,
        contract.start_date,
        contract.end_date,
        contract.renewal_date,
        contract.auto_renews ?? false,
        contract.notice_period_days,
        contract.annual_value,
        contract.total_contract_value,
        contract.fee_structure_summary,
        contract.notes,
        JSON.stringify(fees),
        JSON.stringify(tiers),
      ]
    )

    if (result.rows.length === 0) {
      return NextResponse.json(
        {
          error:
            "Contract has already been approved, changed, or contains existing fees",
        },
        { status: 409 }
      )
    }

    return NextResponse.json({
      success: true,
      status: "approved",
      contractId: result.rows[0].contract_id,
      extractionId: result.rows[0].extraction_id,
      feesSaved: Number(result.rows[0].fees_saved),
      tiersSaved: Number(result.rows[0].tiers_saved),
    })
  } catch (error) {
    if (isUnauthorizedError(error)) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401 }
      )
    }

    console.error("Approve contract error:", error)

    return NextResponse.json(
      { error: "Failed to approve contract" },
      { status: 500 }
    )
  }
}
