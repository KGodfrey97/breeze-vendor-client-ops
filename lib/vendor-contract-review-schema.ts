
import { z } from "zod"

const optionalText = z.string().max(10000).nullable()

const decimal = z.union([
  z.string().regex(
    /^\d+(\.\d{1,8})?$/,
    "Must be a nonnegative decimal"
  ),
  z.null(),
])

const date = z.union([
  z.string().regex(
    /^\d{4}-\d{2}-\d{2}$/,
    "Use YYYY-MM-DD"
  ).refine(
    (value) => {
      const parsed = new Date(`${value}T00:00:00Z`)
      return (
        !Number.isNaN(parsed.getTime()) &&
        parsed.toISOString().slice(0, 10) === value
      )
    },
    "Invalid date"
  ),
  z.null(),
])

const tier = z.object({
  tier_order: z.number().int().positive(),
  min_quantity: decimal,
  max_quantity: decimal,
  unit_amount: decimal,
  percentage_rate: decimal,
  flat_amount: decimal,
  description: optionalText,
}).strict()

const fee = z.object({
  name: z.string().trim().min(1).max(500),
  description: optionalText,

  fee_type: z.enum([
    "fixed",
    "per_unit",
    "percentage",
    "tiered",
    "volume",
    "one_time",
    "minimum",
    "other",
  ]),

  pricing_model: z.enum([
    "flat",
    "graduated",
    "volume",
    "conditional",
    "custom",
  ]).nullable(),

  currency: z.string().length(3).nullable(),

  amount: decimal,
  rate: decimal,

  unit_name: optionalText,
  calculation_basis: optionalText,
  billing_frequency: optionalText,

  minimum_amount: decimal,
  maximum_amount: decimal,

  effective_date: date,
  end_date: date,

  calculation_notes: optionalText,
  source_page: z.number().int().positive().nullable(),
  source_reference: optionalText,
  source_excerpt: optionalText,

  tiers: z.array(tier).max(100),
}).strict()

export const contractReviewSchema = z.object({
  contract: z.object({
    name: optionalText,
    contract_type: optionalText,
    start_date: date,
    end_date: date,
    renewal_date: date,
    auto_renews: z.boolean().nullable(),
    notice_period_days: z.number().int()
      .nonnegative().nullable(),
    annual_value: decimal,
    total_contract_value: decimal,
    fee_structure_summary: optionalText,
    notes: optionalText,
  }).strict(),

  fees: z.array(fee).max(200),

  renewal_terms: z.array(z.string().max(10000)).max(100),
  performance_terms: z.array(z.string().max(10000)).max(100),
  warnings: z.array(z.string().max(10000)).max(100),
}).strict()

export type ContractReviewData =
  z.infer<typeof contractReviewSchema>
