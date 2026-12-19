import {
  CallSnapshotSchema,
  EndCallResponseSchema,
  FollowUpRequestSchema,
  FollowUpResponseSchema,
  StartCallRequestSchema,
  StartCallResponseSchema,
  type CallSnapshot,
  type EndCallResponse,
  type FollowUpRequest,
  type FollowUpResponse,
  type StartCallRequest,
  type StartCallResponse,
} from '@callahead/contract'
import { apiRequest } from './client'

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
