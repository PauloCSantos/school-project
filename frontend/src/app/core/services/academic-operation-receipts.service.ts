import { HttpClient, HttpResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { map } from 'rxjs';
import { API_BASE_URL } from '../tokens/api-base-url.token';

export interface AcademicCommand {
  key: string;
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  receiptId?: string;
}

export interface AcademicReceipt<T> {
  receiptId: string;
  operationId: string;
  state: 'committed';
  committedAt: string;
  expiresAt: string;
  resourceIds: string[];
  result: T;
}

const apiPrefix = '/api/v1/';
const receiptPath = apiPrefix + 'operation-receipts';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const receiptHeader =
  /^\/(?:api\/v1\/)?operation-receipts\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

@Injectable({ providedIn: 'root' })
export class AcademicOperationReceipts {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL);

  command(method: AcademicCommand['method'], path: string): AcademicCommand {
    return { key: crypto.randomUUID(), method, path: apiPrefix + path };
  }

  send<T>(command: AcademicCommand, body?: unknown, version?: number) {
    return this.http
      .request<T>(command.method, this.base + command.path, {
        body,
        observe: 'response',
        headers: {
          'Idempotency-Key': command.key,
          ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
          ...(command.method === 'PATCH' ? { 'Content-Type': 'application/merge-patch+json' } : {}),
        },
      })
      .pipe(map((response) => this.rememberReceipt(command, response)));
  }

  lookup<T = unknown>(command: AcademicCommand) {
    const url = this.base + receiptPath;
    type ReceiptEnvelope = { data: AcademicReceipt<T>; meta: { version: number } };
    const query = command.receiptId
      ? this.http.get<ReceiptEnvelope>(url + '/' + encodeURIComponent(command.receiptId), {
          observe: 'response',
        })
      : this.http.get<ReceiptEnvelope>(url, {
          observe: 'response',
          headers: { 'Idempotency-Key': command.key },
          params: { method: command.method, path: command.path },
        });
    return query.pipe(
      map(({ body, headers, status }) => {
        const receipt = body?.data;
        const etag = headers.get('ETag');
        if (
          status !== 200 ||
          !receipt ||
          body?.meta?.version !== 1 ||
          (etag !== null && etag !== '"1"') ||
          receipt.state !== 'committed' ||
          !uuid.test(receipt.receiptId) ||
          (command.receiptId &&
            receipt.receiptId.toLowerCase() !== command.receiptId.toLowerCase()) ||
          typeof receipt.operationId !== 'string' ||
          !receipt.operationId ||
          !Number.isFinite(Date.parse(receipt.committedAt)) ||
          !Number.isFinite(Date.parse(receipt.expiresAt)) ||
          !Array.isArray(receipt.resourceIds) ||
          !receipt.resourceIds.every((id) => uuid.test(id)) ||
          !receipt.result ||
          typeof receipt.result !== 'object'
        ) {
          throw new Error('Recibo sem confirmação válida.');
        }
        return receipt;
      }),
    );
  }

  private rememberReceipt<T>(command: AcademicCommand, response: HttpResponse<T>): HttpResponse<T> {
    const id = receiptHeader.exec(response.headers.get('Operation-Receipt') ?? '')?.[1];
    if (id) command.receiptId = id;
    return response;
  }
}
