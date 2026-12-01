
"use client"

import { useEffect, useState } from "react"
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  FileText,
  Loader2,
  Plus,
  Save,
  Trash2,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"

import type {
  ContractReviewData,
} from "@/lib/vendor-contract-review-schema"

type Props = {
  vendorId: string
  extractionId: string
  onBack: () => void
  onApproved?: () => void | Promise<void>
}

type ExtractionRecord = {
  id: string
  status: string
  file_name: string
  extracted_data: ContractReviewData | null
  reviewed_data: ContractReviewData | null
}

const FEE_TYPES = [
  "fixed",
  "per_unit",
  "percentage",
  "tiered",
  "volume",
  "one_time",
  "minimum",
  "other",
] as const

const PRICING_MODELS = [
  "flat",
  "graduated",
  "volume",
  "conditional",
  "custom",
] as const

const emptyTier = () => ({
  tier_order: 1,
  min_quantity: "0",
  max_quantity: null,
  unit_amount: null,
  percentage_rate: null,
  flat_amount: null,
  description: null,
})

const display = (value: string | number | null) =>
  value == null ? "" : String(value)

function Field({
  label,
  value,
  onChange,
  type = "text",
}: {
  label: string
  value: string | number | null
  onChange: (value: string) => void
  type?: string
}) {
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <Input
        type={type}
        value={display(value)}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  )
}

export function VendorContractAIReview({
  vendorId,
  extractionId,
  onBack,
  onApproved,
}: Props) {
  const [record, setRecord] =
    useState<ExtractionRecord | null>(null)

  const [draft, setDraft] =
    useState<ContractReviewData | null>(null)

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [approving, setApproving] = useState(false)

  const endpoint =
    `/api/vendors/${vendorId}` +
    `/contracts/extractions/${extractionId}`

  useEffect(() => {
    let cancelled = false

    async function load() {
      try {
        setLoading(true)
        setError(null)

        const response = await fetch(endpoint, {
          cache: "no-store",
        })

        const data = await response.json()

        if (!response.ok) {
          throw new Error(
            data.error || "Failed to load extraction"
          )
        }

        if (!cancelled) {
          const extraction =
            data.extraction as ExtractionRecord

          setRecord(extraction)
          setDraft(
            structuredClone(
              extraction.reviewed_data ??
              extraction.extracted_data
            )
          )
          setDirty(false)
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to load extraction"
          )
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    load()

    return () => {
      cancelled = true
    }
  }, [endpoint])

  function updateContract(
    field: keyof ContractReviewData["contract"],
    value: string | number | boolean | null
  ) {
    setDraft((current) => {
      if (!current) return current

      return {
        ...current,
        contract: {
          ...current.contract,
          [field]: value,
        },
      }
    })

    setDirty(true)
    setMessage(null)
  }

  function updateFee(
    index: number,
    field: keyof ContractReviewData["fees"][number],
    value: unknown
  ) {
    setDraft((current) => {
      if (!current) return current

      return {
        ...current,
        fees: current.fees.map((fee, i) =>
          i === index
            ? { ...fee, [field]: value }
            : fee
        ),
      }
    })

    setDirty(true)
    setMessage(null)
  }

  function updateTier(
    feeIndex: number,
    tierIndex: number,
    field: string,
    value: string | null
  ) {
    setDraft((current) => {
      if (!current) return current

      return {
        ...current,
        fees: current.fees.map((fee, fi) => {
          if (fi !== feeIndex) return fee

          return {
            ...fee,
            tiers: fee.tiers.map((tier, ti) =>
              ti === tierIndex
                ? { ...tier, [field]: value }
                : tier
            ),
          }
        }),
      }
    })

    setDirty(true)
    setMessage(null)
  }

  function addTier(feeIndex: number) {
    setDraft((current) => {
      if (!current) return current

      return {
        ...current,
        fees: current.fees.map((fee, i) => {
          if (i !== feeIndex) return fee

          return {
            ...fee,
            tiers: [
              ...fee.tiers,
              {
                ...emptyTier(),
                tier_order: fee.tiers.length + 1,
              },
            ],
          }
        }),
      }
    })

    setDirty(true)
  }

  function removeTier(
    feeIndex: number,
    tierIndex: number
  ) {
    setDraft((current) => {
      if (!current) return current

      return {
        ...current,
        fees: current.fees.map((fee, i) =>
          i === feeIndex
            ? {
                ...fee,
                tiers: fee.tiers
                  .filter((_, ti) => ti !== tierIndex)
                  .map((tier, ti) => ({
                    ...tier,
                    tier_order: ti + 1,
                  })),
              }
            : fee
        ),
      }
    })

    setDirty(true)
  }

  function removeFee(index: number) {
    setDraft((current) => {
      if (!current) return current

      return {
        ...current,
        fees: current.fees.filter(
          (_, i) => i !== index
        ),
      }
    })

    setDirty(true)
  }

  async function saveDraft() {
    if (!draft || saving) return

    try {
      setSaving(true)
      setError(null)
      setMessage(null)

      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          reviewedData: draft,
        }),
      })

      const data = await response.json()

      if (!response.ok) {
        const detail = data.details?.[0]
        const message = detail
          ? `${detail.path.join(".")}: ${detail.message}`
          : data.error || "Failed to save review"

        throw new Error(message)
      }

      setRecord((current) =>
        current
          ? {
              ...current,
              reviewed_data: structuredClone(draft),
            }
          : current
      )

      setDirty(false)
      setMessage("Review draft saved successfully")
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to save review"
      )
    } finally {
      setSaving(false)
    }
  }


  async function approveContract() {
    if (
      !draft ||
      !record ||
      approving ||
      saving ||
      dirty ||
      record.status !== "review_required"
    ) {
      return
    }

    const confirmed = window.confirm(
      "Approve this contract extraction?\n\n" +
      "This will update the contract details and save " +
      "the reviewed fee structures to the database.\n\n" +
      "Please verify all amounts, tiers, minimums, " +
      "and contractual conditions before continuing."
    )

    if (!confirmed) return

    try {
      setApproving(true)
      setError(null)
      setMessage(null)

      const response = await fetch(
        `${endpoint}/approve`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            confirm: true,
          }),
        }
      )

      const result = await response.json()

      if (!response.ok) {
        throw new Error(
          result.error ||
          "Failed to approve contract"
        )
      }

      setRecord((current) =>
        current
          ? { ...current, status: "approved" }
          : current
      )

      setMessage(
        `Contract approved. Saved ` +
        `${result.feesSaved} fees and ` +
        `${result.tiersSaved} pricing tiers.`
      )

      if (onApproved) {
        try {
          await onApproved()
        } catch (refreshError) {
          console.error(
            "Contract approved, but the view refresh failed:",
            refreshError
          )
        }
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to approve contract"
      )
    } finally {
      setApproving(false)
    }
  }


  if (loading) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading contract extraction...
      </div>
    )
  }

  if (!draft || !record) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-destructive">
          {error || "Extraction data unavailable"}
        </p>
        <Button variant="outline" onClick={onBack}>
          Back to Contracts
        </Button>
      </div>
    )
  }

  const readOnly = record.status !== "review_required"

  const setDecimal = (
    field: keyof ContractReviewData["contract"],
    value: string
  ) => updateContract(field, value || null)

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button
            size="icon"
            variant="outline"
            onClick={() => {
              if (
                dirty &&
                !window.confirm(
                  "Discard unsaved review changes?"
                )
              ) {
                return
              }

              onBack()
            }}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>

          <div>
            <h3 className="text-lg font-semibold">
              AI Contract Review
            </h3>
            <p className="flex items-center gap-1 text-sm text-muted-foreground">
              <FileText className="h-4 w-4" />
              {record.file_name}
            </p>
          </div>
        </div>

        <Button
          onClick={saveDraft}
          disabled={saving || !dirty || readOnly}
        >
          {saving ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Save className="mr-2 h-4 w-4" />
          )}
          {saving ? "Saving..." : "Save Review Draft"}
        </Button>
      </div>

      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {message && (
        <div className="rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm text-primary">
          <Check className="mr-2 inline h-4 w-4" />
          {message}
        </div>
      )}

      {readOnly && (
        <p className="text-sm text-muted-foreground">
          This extraction is no longer editable.
        </p>
      )}

      <fieldset disabled={readOnly} className="space-y-6">
        <section className="space-y-4 rounded-xl border p-4">
          <h4 className="font-semibold">
            Contract Information
          </h4>

          <Field
            label="Contract Name"
            value={draft.contract.name}
            onChange={(v) =>
              updateContract("name", v || null)
            }
          />

          <div className="grid gap-4 md:grid-cols-2">
            <Field
              label="Contract Type"
              value={draft.contract.contract_type}
              onChange={(v) =>
                updateContract("contract_type", v || null)
              }
            />

            <Field
              label="Notice Period (Days)"
              type="number"
              value={draft.contract.notice_period_days}
              onChange={(v) =>
                updateContract(
                  "notice_period_days",
                  v === "" ? null : Number(v)
                )
              }
            />

            {([
              ["start_date", "Start Date"],
              ["end_date", "End Date"],
              ["renewal_date", "Renewal Date"],
            ] as const).map(([key, label]) => (
              <Field
                key={key}
                label={label}
                type="date"
                value={draft.contract[key]}
                onChange={(v) =>
                  updateContract(key, v || null)
                }
              />
            ))}

            <Field
              label="Annual Contract Value"
              value={draft.contract.annual_value}
              onChange={(v) =>
                setDecimal("annual_value", v)
              }
            />

            <Field
              label="Total Contract Value"
              value={draft.contract.total_contract_value}
              onChange={(v) =>
                setDecimal("total_contract_value", v)
              }
            />

            <div className="space-y-2">
              <Label>Auto Renewal</Label>
              <select
                className="flex h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={
                  draft.contract.auto_renews === null
                    ? "unknown"
                    : String(draft.contract.auto_renews)
                }
                onChange={(e) =>
                  updateContract(
                    "auto_renews",
                    e.target.value === "unknown"
                      ? null
                      : e.target.value === "true"
                  )
                }
              >
                <option value="unknown">Unknown</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <Label>Fee Structure Summary</Label>
            <Textarea
              value={display(
                draft.contract.fee_structure_summary
              )}
              onChange={(e) =>
                updateContract(
                  "fee_structure_summary",
                  e.target.value || null
                )
              }
              className="min-h-24"
            />
          </div>

          <div className="space-y-2">
            <Label>Additional Contract Notes</Label>
            <Textarea
              value={display(draft.contract.notes)}
              onChange={(e) =>
                updateContract(
                  "notes",
                  e.target.value || null
                )
              }
            />
          </div>
        </section>

        <section className="space-y-4">
          <div>
            <h4 className="text-lg font-semibold">
              Extracted Fee Structures
            </h4>
            <p className="text-sm text-muted-foreground">
              {draft.fees.length} fee structures.
              Review amounts, conditions and pricing tiers.
            </p>
          </div>

          {draft.fees.map((fee, feeIndex) => (
            <div
              key={feeIndex}
              className="space-y-4 rounded-xl border p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-semibold">
                    Fee {feeIndex + 1}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {fee.source_reference ||
                      "No source clause identified"}
                    {fee.source_page != null &&
                      ` · Page ${fee.source_page}`}
                  </p>
                </div>

                <Button
                  variant="ghost"
                  size="icon"
                  title="Remove Fee"
                  onClick={() => removeFee(feeIndex)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>

              <Field
                label="Fee Name"
                value={fee.name}
                onChange={(v) =>
                  updateFee(feeIndex, "name", v)
                }
              />

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label>Fee Type</Label>
                  <select
                    className="flex h-10 w-full rounded-md border bg-background px-3 text-sm"
                    value={fee.fee_type}
                    onChange={(e) =>
                      updateFee(
                        feeIndex,
                        "fee_type",
                        e.target.value
                      )
                    }
                  >
                    {FEE_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {type.replaceAll("_", " ")}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2">
                  <Label>Pricing Model</Label>
                  <select
                    className="flex h-10 w-full rounded-md border bg-background px-3 text-sm"
                    value={fee.pricing_model ?? ""}
                    onChange={(e) =>
                      updateFee(
                        feeIndex,
                        "pricing_model",
                        e.target.value || null
                      )
                    }
                  >
                    <option value="">Unknown</option>
                    {PRICING_MODELS.map((model) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                  </select>
                </div>

                {([
                  ["amount", "Amount"],
                  ["rate", "Rate (Decimal)"],
                  ["minimum_amount", "Minimum Amount"],
                  ["maximum_amount", "Maximum Amount"],
                  ["unit_name", "Unit Name"],
                  ["billing_frequency", "Billing Frequency"],
                  ["currency", "Currency"],
                  ["calculation_basis", "Calculation Basis"],
                  ["effective_date", "Effective Date"],
                  ["end_date", "End Date"],
                ] as const).map(([key, label]) => (
                  <Field
                    key={key}
                    label={label}
                    type={
                      key === "effective_date" ||
                      key === "end_date"
                        ? "date"
                        : "text"
                    }
                    value={fee[key]}
                    onChange={(v) =>
                      updateFee(
                        feeIndex,
                        key,
                        v || null
                      )
                    }
                  />
                ))}
              </div>

              {fee.tiers.length > 0 && (
                <div className="space-y-3 rounded-lg bg-muted/20 p-3">
                  <h5 className="font-medium">
                    Pricing Tiers
                  </h5>

                  {fee.tiers.map((tier, tierIndex) => (
                    <div
                      key={tierIndex}
                      className="space-y-3 rounded-lg border bg-background p-3"
                    >
                      <div className="flex items-center justify-between">
                        <p className="text-sm font-medium">
                          Tier {tierIndex + 1}
                        </p>
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() =>
                            removeTier(
                              feeIndex,
                              tierIndex
                            )
                          }
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>

                      <div className="grid gap-3 md:grid-cols-2">
                        {([
                          ["min_quantity", "Min Quantity (inclusive)"],
                          ["max_quantity", "Max Quantity (exclusive)"],
                          ["unit_amount", "Unit Amount"],
                          ["percentage_rate", "Percentage Rate"],
                          ["flat_amount", "Flat Amount"],
                        ] as const).map(([key, label]) => (
                          <Field
                            key={key}
                            label={label}
                            value={tier[key]}
                            onChange={(v) =>
                              updateTier(
                                feeIndex,
                                tierIndex,
                                key,
                                v || null
                              )
                            }
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {(fee.fee_type === "tiered" ||
                fee.fee_type === "volume" ||
                fee.tiers.length > 0) && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => addTier(feeIndex)}
                >
                  <Plus className="mr-2 h-4 w-4" />
                  Add Tier
                </Button>
              )}

              <div className="space-y-2">
                <Label>Calculation Notes</Label>
                <Textarea
                  value={display(fee.calculation_notes)}
                  onChange={(e) =>
                    updateFee(
                      feeIndex,
                      "calculation_notes",
                      e.target.value || null
                    )
                  }
                />
              </div>

              <div className="space-y-2">
                <Label>Source Excerpt</Label>
                <p className="rounded-md bg-muted/30 p-3 text-sm text-muted-foreground">
                  {fee.source_excerpt ||
                    "No supporting excerpt found"}
                </p>
              </div>
            </div>
          ))}
        </section>

        <section className="space-y-3 rounded-xl border p-4">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <h4 className="font-semibold">
              AI Review Warnings
            </h4>
          </div>

          {draft.warnings.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No warnings reported.
            </p>
          ) : (
            <ul className="list-disc space-y-2 pl-5 text-sm">
              {draft.warnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          )}
        </section>

        <section className="space-y-3 rounded-xl border p-4">
          <h4 className="font-semibold">
            Additional Contract Terms
          </h4>

          <p className="text-sm font-medium">
            Renewal Terms
          </p>
          {draft.renewal_terms.map((term, index) => (
            <p
              key={index}
              className="rounded-md bg-muted/20 p-3 text-sm"
            >
              {term}
            </p>
          ))}

          <p className="text-sm font-medium">
            Performance Terms
          </p>
          {draft.performance_terms.map((term, index) => (
            <p
              key={index}
              className="rounded-md bg-muted/20 p-3 text-sm"
            >
              {term}
            </p>
          ))}
        </section>
      </fieldset>

      <div className="flex flex-wrap justify-between gap-3 border-t pt-4">
        <Button variant="outline" onClick={onBack}>
          Back to Contracts
        </Button>

        
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            variant="outline"
            onClick={saveDraft}
            disabled={
              !dirty ||
              saving ||
              approving ||
              readOnly
            }
          >
            <Save className="mr-2 h-4 w-4" />
            {saving ? "Saving..." : "Save Review Draft"}
          </Button>

          <Button
            onClick={approveContract}
            disabled={
              dirty ||
              saving ||
              approving ||
              readOnly ||
              !record.reviewed_data
            }
          >
            {approving ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Check className="mr-2 h-4 w-4" />
            )}

            {approving
              ? "Approving..."
              : "Approve & Save"}
          </Button>
        </div>
      </div>
    </div>
  )
}
