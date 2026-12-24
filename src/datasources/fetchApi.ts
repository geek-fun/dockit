import type { ImportBatch } from './capabilityInvoker';
import { buildAuthHeader, buildURL, CustomError, debug, jsonify } from '../common';
import { lang } from '../lang';
import { invoke } from '@tauri-apps/api/core';
import { get } from 'lodash';

import type { SearchConnection, SshConnectionConfig } from '@/store';

type FetchApiOptions = {
  importBatch?: ImportBatch;
  connectionId?: string;
  revision?: string;
  method: string;
  headers: {
    [key: string]: string | number | undefined;
  };
  agent: { ssl: boolean } | undefined;
  payload?: string;
  sshTunnel?: SshConnectionConfig | null;
};

const extractEsError = (data: unknown): string | null => {
  const error = get(data, 'error');
  if (!error) return null;
  if (typeof error === 'string') return error;

  const type = get(error, 'type');
  const reason = get(error, 'reason');
  if (type && reason) {
    return `${type}: ${reason}`;
  }
  if (reason) return reason;
  if (type) return type;
  try {
    const stringified = jsonify.stringify(error);
    return stringified.length > 500 ? stringified.slice(0, 500) + '...' : stringified;
  } catch {
    return null;
  }
};

const handleFetch = (result: {
  data: unknown;
  status: number;
  details: string | undefined;
  errorType?: string;
}) => {
  if (result.status >= 200 && result.status < 300) {
    return result.data;
  }
  if ([404, 400].includes(result.status)) {
    return result.data || jsonify.parse(result.details || '');
  }
  if (result.status === 401) {
    throw new CustomError(result.status, lang.global.t('connection.unAuthorized'));
  }
  if (result.status === 403) {
    const esError = extractEsError(result.data);
    throw new CustomError(result.status, esError || result.details || '');
  }

  const esError = extractEsError(result.data);
  throw new CustomError(result.status, esError || result.details || '', result.errorType);
};

const fetchWrapper = async ({
  source,
  importBatch,
  method,
  path,
  queryParameters,
  payload,
  host,
  port,
  username,
  password,
  authType,
  apiKey,
  ssl,
  sshTunnel,
}: {
  importBatch?: ImportBatch;
  source?: Omit<Partial<SearchConnection>, 'sshTunnel'>;
  method: string;
  path?: string;
  queryParameters?: string;
  payload?: string;
  username?: string;
  password?: string;
  authType?: 'basic' | 'apiKey' | 'aws';
  apiKey?: string;
  host: string;
  port: number;
  ssl: boolean;
  sshTunnel?: SshConnectionConfig | null;
}) => {
  const url = buildURL(host, port, path, queryParameters);
  if (authType === 'aws' && source) {
    const target = new URL(url);
    const { id, type, auth, region, awsService, collectionId, collectionName, targetIndex } =
      source;
    const context = {
      revision: source.revision,
      type,
      host,
      port,
      auth:
        id == null
          ? auth
          : {
              kind: auth?.kind,
              identityId: auth?.identityId,
              profileName: auth?.profileName,
            },
      region,
      awsService,
      collectionId,
      collectionName,
      targetIndex,
      authType,
      sshTunnel: id == null ? sshTunnel : undefined,
      sslCertVerification: true,
    };
    const response = await invoke<string>('aws_search_request', {
      ...(importBatch && { importBatch }),
      connectionId: id == null ? null : String(id),
      config: context,
      method,
      path: target.pathname + target.search,
      body: payload ?? null,
    }).catch(e => {
      throw new CustomError(502, String(e));
    });
    const result = jsonify.parse(response);
    if (result.status >= 400) throw new CustomError(result.status, result.message);
    return handleFetch({ ...result, details: result.message });
  }
  const authHeader = buildAuthHeader(authType, username, password, apiKey);
  const { data, status, details, errorType } = await fetchRequest(url, {
    importBatch,
    connectionId: source?.id == null ? undefined : String(source.id),
    revision: source?.revision,
    method,
    headers: { ...authHeader },
    payload,
    agent: { ssl },
    sshTunnel,
  });
  return handleFetch({ data, status, details, errorType });
};

const fetchRequest = async (
  url: string,
  {
    method,
    headers: inputHeaders,
    payload,
    agent: agentSslConf,
    sshTunnel,
    connectionId,
    revision,
    importBatch,
  }: FetchApiOptions,
) => {
  const agent = {
    ssl:
      !!agentSslConf?.ssl && (/^https:\/\//i.test(url) || (!!connectionId && !url.includes('://'))),
  };

  const headers = jsonify.parse(
    jsonify.stringify({ 'Content-Type': 'application/json', ...inputHeaders }),
  );
  try {
    const response = await invoke<string>('fetch_api', {
      ...(importBatch && { importBatch }),
      url,
      ...(connectionId ? { connectionId, revision } : {}),
      options: { method, headers, body: payload ?? undefined, agent },
      sshTunnel: sshTunnel || null,
    });

    const { status, message, data } = jsonify.parse(response) as {
      status: number;
      message: string;
      data: unknown;
    };

    if (status >= 200 && status < 500) {
      return { status, details: message, data };
    }

    throw new CustomError(status, message);
  } catch (e) {
    debug('error encountered while node-fetch fetch target:', e);

    // When Rust returns Err(String), Tauri passes it as a plain string (JSON)
    if (typeof e === 'string') {
      try {
        const parsed = jsonify.parse(e) as {
          status?: number;
          message?: string;
          error_type?: string;
        };
        return {
          status: parsed.status || 500,
          details: parsed.message || e,
          errorType: parsed.error_type,
        };
      } catch {
        return { status: 500, details: e };
      }
    }

    const error = e as CustomError;
    const details = error.details || error.message;
    return {
      status: error.status || 500,
      details: typeof details === 'string' ? details : jsonify.stringify(details),
    };
  }
};

const loadHttpClient = (
  input: Pick<
    Partial<SearchConnection>,
    | 'id'
    | 'revision'
    | 'type'
    | 'auth'
    | 'region'
    | 'awsService'
    | 'collectionName'
    | 'collectionId'
    | 'targetIndex'
  > & {
    host: string;
    port: number;
    username?: string;
    password?: string;
    authType?: 'basic' | 'apiKey' | 'aws';
    apiKey?: string;
    sslCertVerification: boolean;
    sshTunnel?: SshConnectionConfig | null;
  },
) => {
  const con = {
    ...input,
    auth: input.auth ? { ...input.auth } : undefined,
    sshTunnel: input.sshTunnel ? JSON.parse(JSON.stringify(input.sshTunnel)) : input.sshTunnel,
  };
  return {
    get: async <T = unknown>(
      path?: string,
      queryParameters?: string,
      payload?: string,
    ): Promise<T> =>
      fetchWrapper({
        ...con,
        source: con,
        method: 'GET',
        path,
        queryParameters,
        payload,
        ssl: con.sslCertVerification,
        sshTunnel: con.sshTunnel,
      }) as Promise<T>,
    post: async <T = unknown>(
      path: string,
      queryParameters?: string,
      payload?: string,
      importBatch?: ImportBatch,
    ): Promise<T> =>
      fetchWrapper({
        importBatch,
        ...con,
        source: con,
        method: 'POST',
        path,
        queryParameters,
        payload,
        ssl: con.sslCertVerification,
        sshTunnel: con.sshTunnel,
      }) as Promise<T>,
    put: async <T = unknown>(
      path: string,
      queryParameters?: string,
      payload?: string,
    ): Promise<T> =>
      fetchWrapper({
        ...con,
        source: con,
        method: 'PUT',
        path,
        queryParameters,
        payload,
        ssl: con.sslCertVerification,
        sshTunnel: con.sshTunnel,
      }) as Promise<T>,

    delete: async <T = unknown>(
      path: string,
      queryParameters?: string,
      payload?: string,
    ): Promise<T> =>
      fetchWrapper({
        ...con,
        source: con,
        method: 'DELETE',
        path,
        queryParameters,
        payload,
        ssl: con.sslCertVerification,
        sshTunnel: con.sshTunnel,
      }) as Promise<T>,
  };
};

export { loadHttpClient };
