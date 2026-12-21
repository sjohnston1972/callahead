import {
  BookingAnswerRequestSchema,
  BookingAnswerResponseSchema,
  CallListResponseSchema,
  CallSnapshotSchema,
  EndCallResponseSchema,
  FollowUpRequestSchema,
  FollowUpResponseSchema,
  PreviewRequestSchema,
  PreviewResponseSchema,
  PublishRequestSchema,
  PublishResponseSchema,
  StartCallRequestSchema,
  StartCallResponseSchema,
  StartDemoCallRequestSchema,
  type BookingAnswerRequest,
  type BookingAnswerResponse,
  type CallListResponse,
  type CallSnapshot,
  type EndCallResponse,
  type FollowUpRequest,
  type FollowUpResponse,
  type PreviewRequest,
  type PreviewResponse,
  type PublishRequest,
  type PublishResponse,
  type StartCallRequest,
  type StartCallResponse,
  type StartDemoCallRequest,
} from '@callahead/contract'
import { apiRequest, apiRequestVoid } from './client'

/** Real backend branch ID for the judge demo venue (matches apps/worker/src/api/branch.ts). */
export const DEMO_BRANCH_ID = 'casa-lima-demo'

export async function startCall(
  request: StartCallRequest,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<StartCallResponse> {
  const validated = StartCallRequestSchema.parse(request)
  return apiRequest('/calls', {
    method: 'POST',
    body: validated,
    idempotencyKey,
    schema: StartCallResponseSchema,
    signal,
  })
}

export async function startDemoCall(
  request: StartDemoCallRequest,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<StartCallResponse> {
  const validated = StartDemoCallRequestSchema.parse(request)
  return apiRequest('/demo/calls', {
    method: 'POST',
    body: validated,
    idempotencyKey,
    schema: StartCallResponseSchema,
    signal,
  })
}

export async function listCalls(
  cursor?: string,
  signal?: AbortSignal,
): Promise<CallListResponse> {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
  return apiRequest(`/calls${query}`, {
    method: 'GET',
    schema: CallListResponseSchema,
    signal,
  })
}

export async function getCallSnapshot(
  callId: string,
  signal?: AbortSignal,
): Promise<CallSnapshot> {
  return apiRequest(`/calls/${encodeURIComponent(callId)}`, {
    method: 'GET',
    schema: CallSnapshotSchema,
    signal,
  })
}

export interface CallSnapshotWithMeta {
  snapshot: CallSnapshot
  /** Server timestamp parsed from the HTTP Date response header, or null if unavailable. */
  serverTimeMs: number | null
  /** Local timestamp recorded when the snapshot response arrived. */
  receivedAtMs: number
}

export async function getCallSnapshotWithMeta(
  callId: string,
  signal?: AbortSignal,
): Promise<CallSnapshotWithMeta> {
  let serverTimeMs: number | null = null
  const snapshot = await apiRequest(`/calls/${encodeURIComponent(callId)}`, {
    method: 'GET',
    schema: CallSnapshotSchema,
    signal,
    onResponse: (response) => {
      const dateHeader = response.headers.get('Date')
      if (dateHeader) {
        const parsed = Date.parse(dateHeader)
        if (Number.isFinite(parsed)) {
          serverTimeMs = parsed
        }
      }
    },
  })
  return { snapshot, serverTimeMs, receivedAtMs: Date.now() }
}

export async function sendFollowUp(
  callId: string,
  request: FollowUpRequest,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<FollowUpResponse> {
  const validated = FollowUpRequestSchema.parse(request)
  return apiRequest(`/calls/${encodeURIComponent(callId)}/follow-ups`, {
    method: 'POST',
    body: validated,
    idempotencyKey,
    schema: FollowUpResponseSchema,
    signal,
  })
}

export async function endCall(
  callId: string,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<EndCallResponse> {
  return apiRequest(`/calls/${encodeURIComponent(callId)}/end`, {
    method: 'POST',
    idempotencyKey,
    schema: EndCallResponseSchema,
    signal,
  })
}

export async function answerOffer(
  callId: string,
  request: BookingAnswerRequest,
  signal?: AbortSignal,
): Promise<BookingAnswerResponse> {
  const validated = BookingAnswerRequestSchema.parse(request)
  return apiRequest(`/calls/${encodeURIComponent(callId)}/booking`, {
    method: 'POST',
    body: validated,
    schema: BookingAnswerResponseSchema,
    signal,
  })
}

export async function createReportPreview(
  callId: string,
  request: PreviewRequest,
  signal?: AbortSignal,
): Promise<PreviewResponse> {
  const validated = PreviewRequestSchema.parse(request)
  return apiRequest(`/calls/${encodeURIComponent(callId)}/preview`, {
    method: 'POST',
    body: validated,
    schema: PreviewResponseSchema,
    signal,
  })
}

export async function publishReport(
  request: PublishRequest,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<PublishResponse> {
  const validated = PublishRequestSchema.parse(request)
  return apiRequest('/reports', {
    method: 'POST',
    body: validated,
    idempotencyKey,
    schema: PublishResponseSchema,
    signal,
  })
}

export async function withdrawReport(reportId: string, signal?: AbortSignal): Promise<void> {
  await apiRequestVoid(`/reports/${encodeURIComponent(reportId)}`, {
    method: 'DELETE',
    signal,
  })
}

export async function deleteCall(callId: string, signal?: AbortSignal): Promise<void> {
  await apiRequestVoid(`/calls/${encodeURIComponent(callId)}`, {
    method: 'DELETE',
    signal,
  })
}
