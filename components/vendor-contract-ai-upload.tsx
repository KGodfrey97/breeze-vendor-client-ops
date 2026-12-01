
"use client"

import {
  useRef,
  useState,
} from "react"

import {
  AlertCircle,
  CheckCircle2,
  FileText,
  FileUp,
  Loader2,
  Sparkles,
  X,
} from "lucide-react"

import { Button } from "@/components/ui/button"

type Props = {
  vendorId: string
  onCancel: () => void
  onCreated?: () => void | Promise<void>
  onReview: (extractionId: string) => void
}

type Step =
  | "idle"
  | "creating"
  | "uploading"
  | "verifying"
  | "extracting"
  | "completed"
  | "error"

const MAX_FILE_SIZE = 20 * 1024 * 1024

const STEPS = [
  { id: "creating", label: "Create draft contract" },
  { id: "uploading", label: "Upload document to S3" },
  { id: "verifying", label: "Verify document upload" },
  { id: "extracting", label: "Analyze contract with AI" },
] as const

async function readJson(
  response: Response,
  step: string
) {
  const raw = await response.text()

  let data: any

  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error(
      `${step} returned an unexpected response ` +
      `(HTTP ${response.status})`
    )
  }

  if (!response.ok) {
    throw new Error(
      data?.error ||
      `${step} failed (HTTP ${response.status})`
    )
  }

  return data
}

export function VendorContractAIUpload({
  vendorId,
  onCancel,
  onCreated,
  onReview,
}: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [file, setFile] = useState<File | null>(null)
  const [step, setStep] = useState<Step>("idle")
  const [failedStep, setFailedStep] =
    useState<Step | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [contractId, setContractId] =
    useState<string | null>(null)
  const [documentId, setDocumentId] =
    useState<string | null>(null)
  const [extractionId, setExtractionId] =
    useState<string | null>(null)

  const busy = [
    "creating",
    "uploading",
    "verifying",
    "extracting",
  ].includes(step)

  function selectFile(selected: File | null) {
    if (busy) return

    setError(null)
    setFailedStep(null)
    setStep("idle")

    if (!selected) {
      setFile(null)
      return
    }

    const validExtension = /\.(pdf|docx)$/i.test(
      selected.name
    )

    if (!validExtension) {
      setError("Only PDF and DOCX files are supported.")
      setFile(null)
      return
    }

    if (
      selected.size <= 0 ||
      selected.size > MAX_FILE_SIZE
    ) {
      setError("File must be between 1 byte and 20 MB.")
      setFile(null)
      return
    }

    setFile(selected)

    // Clear previous IDs when selecting a new file.
    setContractId(null)
    setDocumentId(null)
    setExtractionId(null)
  }

  async function runUpload() {
    if (!file || busy) return

    let currentStep: Step = "creating"
    let currentContractId = contractId
    let currentDocumentId = documentId

    setError(null)
    setFailedStep(null)

    try {
      // ---------------------------------
      // 1. CREATE DRAFT CONTRACT
      // ---------------------------------
      if (!currentContractId) {
        currentStep = "creating"
        setStep(currentStep)

        const response = await fetch(
          `/api/vendors/${vendorId}/contracts/ai-draft`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              filename: file.name,
              fileSize: file.size,
            }),
          }
        )

        const data = await readJson(
          response,
          "Create draft"
        )

        currentContractId = data.contractId

        if (!currentContractId) {
          throw new Error(
            "Draft API did not return a contract ID"
          )
        }

        setContractId(currentContractId)
      }

      // ---------------------------------
      // 2. REQUEST UPLOAD URL
      // ---------------------------------
      if (!currentDocumentId) {
        currentStep = "uploading"
        setStep(currentStep)

        const response = await fetch(
          `/api/vendors/${vendorId}/contracts/upload-url`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              contractId: currentContractId,
              filename: file.name,
              fileSize: file.size,
              documentType: "contract",
            }),
          }
        )

        const data = await readJson(
          response,
          "Prepare upload"
        )

        if (
          !data.documentId ||
          !data.uploadUrl ||
          !data.contentType
        ) {
          throw new Error(
            "Upload API returned incomplete data"
          )
        }

        // Upload directly to S3.
        const s3Response = await fetch(
          data.uploadUrl,
          {
            method: "PUT",
            headers: {
              "Content-Type": data.contentType,
            },
            body: file,
          }
        )

        if (!s3Response.ok) {
          // Do not display a signed URL in an error.
          const errorBody = await s3Response.text()
            .catch(() => "")

          console.error(
            "S3 upload error:",
            s3Response.status,
            errorBody.slice(0, 1000)
          )

          throw new Error(
            `S3 upload failed (HTTP ${s3Response.status})`
          )
        }

        currentDocumentId = data.documentId
        setDocumentId(currentDocumentId)
      }

      // ---------------------------------
      // 3. VERIFY UPLOAD
      // ---------------------------------
      currentStep = "verifying"
      setStep(currentStep)

      const verifyResponse = await fetch(
        `/api/vendors/${vendorId}/contracts/documents/${currentDocumentId}/complete`,
        {
          method: "POST",
        }
      )

      await readJson(
        verifyResponse,
        "Verify upload"
      )

      // ---------------------------------
      // 4. EXTRACT CONTRACT
      // ---------------------------------
      currentStep = "extracting"
      setStep(currentStep)

      const extractionResponse = await fetch(
        `/api/vendors/${vendorId}/contracts/documents/${currentDocumentId}/extract`,
        {
          method: "POST",
        }
      )

      const extraction = await readJson(
        extractionResponse,
        "AI extraction"
      )

      if (!extraction.extractionId) {
        throw new Error(
          "AI extraction returned no extraction ID"
        )
      }

      setExtractionId(extraction.extractionId)
      setStep("completed")

      // ---------------------------------
      // 5. OPEN REVIEW
      // ---------------------------------
      onReview(extraction.extractionId)
    } catch (err) {
      setFailedStep(currentStep)
      setStep("error")

      setError(
        err instanceof Error
          ? err.message
          : "Contract upload failed"
      )
    }
  }

  function reset() {
    if (busy) return

    setFile(null)
    setStep("idle")
    setError(null)
    setFailedStep(null)
    setContractId(null)
    setDocumentId(null)
    setExtractionId(null)

    if (fileInputRef.current) {
      fileInputRef.current.value = ""
    }
  }

  const activeIndex = STEPS.findIndex(
    (item) =>
      item.id === (
        step === "error"
          ? failedStep
          : step
      )
  )

  return (
    <div className="space-y-5 rounded-xl border bg-card p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="rounded-lg bg-primary/10 p-2">
            <Sparkles className="h-5 w-5 text-primary" />
          </div>

          <div>
            <h3 className="font-semibold">
              Upload Contract with AI
            </h3>
            <p className="text-sm text-muted-foreground">
              Extract contract details and fee structures
              automatically.
            </p>
          </div>
        </div>

        <Button
          variant="ghost"
          size="icon"
          onClick={onCancel}
          disabled={busy}
          title="Close"
        >
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div
        className="cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition-colors hover:border-primary/50"
        onClick={() => {
          if (!busy) fileInputRef.current?.click()
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.docx"
          className="hidden"
          disabled={busy}
          onChange={(event) =>
            selectFile(event.target.files?.[0] ?? null)
          }
        />

        {file ? (
          <>
            <FileText className="mx-auto mb-3 h-8 w-8 text-primary" />
            <p className="break-all text-sm font-medium">
              {file.name}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {(file.size / 1024 / 1024).toFixed(2)} MB
            </p>
          </>
        ) : (
          <>
            <FileUp className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
            <p className="text-sm font-medium">
              Click to select a contract
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              PDF or DOCX · Maximum 20 MB
            </p>
          </>
        )}
      </div>

      {busy && (
        <div className="space-y-2">
          <p className="text-sm font-medium">
            Processing Contract
          </p>

          {STEPS.map((item, index) => {
            const finished = index < activeIndex
            const active = index === activeIndex

            return (
              <div
                key={item.id}
                className="flex items-center gap-3 rounded-md px-3 py-2 text-sm"
              >
                {finished ? (
                  <CheckCircle2 className="h-4 w-4 text-primary" />
                ) : active ? (
                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                ) : (
                  <div className="h-4 w-4 rounded-full border" />
                )}

                <span
                  className={
                    active
                      ? "font-medium"
                      : "text-muted-foreground"
                  }
                >
                  {item.label}
                </span>
              </div>
            )
          })}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />

            <div>
              <p className="text-sm font-medium text-destructive">
                Upload or analysis failed
              </p>
              <p className="mt-1 text-sm text-destructive">
                {error}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                The draft contract may already exist.
                You can retry or choose another file.
              </p>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="outline"
          disabled={busy}
          onClick={reset}
        >
          Clear
        </Button>

        <Button
          disabled={!file || busy}
          onClick={runUpload}
        >
          {busy ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Sparkles className="mr-2 h-4 w-4" />
          )}

          {busy
            ? "Processing..."
            : step === "error"
              ? "Retry Upload"
              : "Upload & Analyze"}
        </Button>
      </div>

      <p className="text-xs text-muted-foreground">
        AI-generated results require review before
        they become verified contract information.
      </p>
    </div>
  )
}
