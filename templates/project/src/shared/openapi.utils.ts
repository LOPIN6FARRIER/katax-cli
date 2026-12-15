/**
 * OpenAPI 3.1 built at runtime from the real routes and the katax-core
 * validators (schema.toJsonSchema() - JSON Schema draft 2020-12).
 *
 * Each route declares its docs next to the handler with docs():
 *
 *   router.get('/', docs({ operationId: 'listHabits', summary: 'List habits', query: listHabitsQuerySchema }), listHabitsHandler);
 *
 * docs() is a no-op middleware carrying metadata. At boot the router tree is
 * walked (route-map.utils.ts), so the document always matches the code: no
 * generation step, no openapi.json to copy into dist/.
 *
 * Responses: name the schemas clients will turn into types with named(), so
 * generators (TypeTide, openapi-typescript) keep the name instead of guessing:
 *
 *   const Habit = named('Habit', habitResponseSchema);
 *   router.get('/:id', docs({ operationId: 'getHabit', summary: 'Get a habit', response: Habit }), getHabitHandler);
 *   router.get('/', docs({ operationId: 'listHabits', summary: 'List habits', response: arrayOf(Habit), paginated: true }), listHabitsHandler);
 */
import type { Application, Request, RequestHandler, Response } from 'express';
import swaggerUi from 'swagger-ui-express';
import { domainOf, listEndpoints } from './route-map.utils.js';

interface JsonSchemaSource {
  toJsonSchema(): unknown;
}

type JsonSchema = Record<string, unknown> & {
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
};

export interface RouteDoc {
  /**
   * Unique, stable name of the operation (camelCase: listHabits, getHabit).
   * Client generators (TypeTide, openapi-typescript, SDKs) name their types
   * and functions after it instead of guessing from the path.
   */
  operationId?: string;
  summary: string;
  description?: string;
  /** Defaults to the resource segment after /api. */
  tags?: string[];
  /** URL params schema (e.g. the `:id` validator). */
  params?: JsonSchemaSource | JsonSchema;
  /** Query string schema. */
  query?: JsonSchemaSource | JsonSchema;
  /** JSON body schema. */
  body?: JsonSchemaSource | JsonSchema;
  /** Schema of `data` in the success envelope (katax schema or plain JSON Schema). */
  response?: JsonSchemaSource | JsonSchema;
  /** Success status code (default 200, 201 for POST). */
  status?: number;
  /** Adds the pagination fields (currentPage, totalPages...) next to `data`, as createResponse.success() sends them. */
  paginated?: boolean;
  deprecated?: boolean;
}

const DOC_KEY = '__kataxRouteDoc';

/**
 * Named schemas, emitted under components.schemas. Clients that generate types
 * from the document keep these names instead of guessing one from the path.
 */
const namedSchemas = new Map<string, JsonSchemaSource | JsonSchema>();

/**
 * Registers a schema as components.schemas[name] and returns a $ref to it.
 * Use it in docs({ body, response }): `response: named('Habit', habitResponseSchema)`.
 */
export function named(name: string, source: JsonSchemaSource | JsonSchema): JsonSchema {
  const existing = namedSchemas.get(name);
  if (existing && existing !== source) {
    throw new Error(`OpenAPI schema name "${name}" is already used by another schema`);
  }
  namedSchemas.set(name, source);
  return { $ref: `#/components/schemas/${name}` };
}

/**
 * The schema with some properties replaced, typically by a named() $ref so a
 * nested object gets its own model name:
 * withProperties(habitResponseSchema, { reminders: arrayOf(named('Reminder', reminderResponseSchema)) }).
 */
export function withProperties(source: JsonSchemaSource | JsonSchema, overrides: Record<string, JsonSchema>): JsonSchema {
  const schema = toSchema(source) ?? {};
  return { ...schema, properties: { ...(schema.properties ?? {}), ...overrides } };
}

/** `{ type: 'array', items }` for a list response. */
export function arrayOf(items: JsonSchemaSource | JsonSchema): JsonSchema {
  return { type: 'array', items: toSchema(items) };
}

/** Top-level pagination fields of a list response (see pagination.utils.ts buildPaginationMeta). */
const PAGINATION_PROPERTIES = {
  currentPage: { type: 'integer' },
  totalPages: { type: 'integer' },
  totalItems: { type: 'integer' },
  totalCount: { type: 'integer' },
  hasMorePages: { type: 'boolean' }
};

type DocHandler = RequestHandler & { [DOC_KEY]?: RouteDoc };

/** Attaches OpenAPI metadata to a route. Does nothing at request time. */
export function docs(meta: RouteDoc): RequestHandler {
  const handler: DocHandler = (_req, _res, next) => next();
  handler[DOC_KEY] = meta;
  return handler;
}

function toSchema(source: JsonSchemaSource | JsonSchema | undefined): JsonSchema | undefined {
  if (!source) return undefined;
  if (typeof (source as JsonSchemaSource).toJsonSchema === 'function') {
    return (source as JsonSchemaSource).toJsonSchema() as JsonSchema;
  }
  return source as JsonSchema;
}

function toParameters(location: 'path' | 'query', schema: JsonSchema | undefined): Record<string, unknown>[] {
  if (!schema?.properties) return [];
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties).map(([name, property]) => {
    const { description, ...propertySchema } = property;
    return {
      name,
      in: location,
      required: location === 'path' ? true : required.has(name),
      ...(typeof description === 'string' ? { description } : {}),
      schema: propertySchema
    };
  });
}

const ERROR_RESPONSE = { $ref: '#/components/responses/Error' };

export interface OpenApiOptions {
  title: string;
  version: string;
  description?: string;
  /** Public base URL (e.g. https://api.example.com). Defaults to the request's own origin. */
  serverUrl?: string;
  /** Only paths starting with this prefix are documented. Default '/api'. */
  pathPrefix?: string;
  /** Paths starting with any of these are left out (e.g. MCP / OAuth protocol endpoints). */
  excludePrefixes?: string[];
}

export function buildOpenApiDocument(app: Application, options: OpenApiOptions): Record<string, unknown> {
  const prefix = options.pathPrefix ?? '/api';
  const paths: Record<string, Record<string, unknown>> = {};
  const operationIds = new Map<string, string>();

  for (const endpoint of listEndpoints(app)) {
    if (!endpoint.path.startsWith(prefix)) continue;
    if (options.excludePrefixes?.some((excluded) => endpoint.path.startsWith(excluded))) continue;
    const doc = endpoint.handlers.map((h) => (h as DocHandler)[DOC_KEY]).find(Boolean);

    // ":section(home|music)" -> "{section}": the inline regexp is Express-only.
    const openApiPath = endpoint.path.replace(/:([A-Za-z0-9_]+)(\([^)]*\))?/g, '{$1}');
    const pathParamNames = [...endpoint.path.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1]!);
    const method = endpoint.method.toLowerCase();

    const documentedParams = toParameters('path', toSchema(doc?.params));
    const documentedNames = new Set(documentedParams.map((p) => p.name));
    const parameters = [
      ...documentedParams.filter((p) => pathParamNames.includes(p.name as string)),
      ...pathParamNames
        .filter((name) => !documentedNames.has(name))
        .map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
      ...toParameters('query', toSchema(doc?.query))
    ];

    const status = String(doc?.status ?? (endpoint.method === 'POST' ? 201 : 200));
    const dataSchema = toSchema(doc?.response);
    if (doc?.operationId) {
      const previous = operationIds.get(doc.operationId);
      if (previous) {
        throw new Error(
          `OpenAPI operationId "${doc.operationId}" is used by ${previous} and ${endpoint.method} ${endpoint.path}`
        );
      }
      operationIds.set(doc.operationId, `${endpoint.method} ${endpoint.path}`);
    }

    const operation: Record<string, unknown> = {
      ...(doc?.operationId ? { operationId: doc.operationId } : {}),
      tags: doc?.tags ?? [domainOf(endpoint.path)],
      summary: doc?.summary ?? `${endpoint.method} ${endpoint.path}`,
      ...(doc?.description ? { description: doc.description } : {}),
      ...(doc?.deprecated ? { deprecated: true } : {}),
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(doc?.body
        ? { requestBody: { required: true, content: { 'application/json': { schema: toSchema(doc.body) } } } }
        : {}),
      ...(endpoint.requiresAuth ? { security: [{ bearerAuth: [] }] } : {}),
      responses: {
        [status]: {
          description: 'Success',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: [
                  'success',
                  'message',
                  ...(dataSchema ? ['data'] : []),
                  ...(doc?.paginated ? Object.keys(PAGINATION_PROPERTIES) : [])
                ],
                properties: {
                  success: { const: true },
                  message: { type: 'string' },
                  ...(dataSchema ? { data: dataSchema } : {}),
                  ...(doc?.paginated ? PAGINATION_PROPERTIES : {})
                }
              }
            }
          }
        },
        ...(doc?.body || doc?.query || doc?.params ? { '422': ERROR_RESPONSE } : {}),
        ...(endpoint.requiresAuth ? { '401': ERROR_RESPONSE } : {}),
        ...(pathParamNames.length > 0 ? { '404': ERROR_RESPONSE } : {}),
        '500': ERROR_RESPONSE
      }
    };

    paths[openApiPath] = { ...(paths[openApiPath] ?? {}), [method]: operation };
  }

  return {
    openapi: '3.1.0',
    info: { title: options.title, version: options.version, ...(options.description ? { description: options.description } : {}) },
    ...(options.serverUrl ? { servers: [{ url: options.serverUrl }] } : {}),
    paths,
    components: {
      ...(namedSchemas.size > 0
        ? { schemas: Object.fromEntries([...namedSchemas].map(([name, source]) => [name, toSchema(source)])) }
        : {}),
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      responses: {
        Error: {
          description: 'Error (public error contract)',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['success', 'message', 'error'],
                properties: {
                  success: { const: false },
                  message: { type: 'string', description: 'Friendly sentence, safe to show to users.' },
                  error: { type: 'string', description: 'Stable code: VALIDATION_ERROR, NOT_FOUND, UNAUTHORIZED...' },
                  details: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['field', 'message'],
                      properties: { field: { type: 'string' }, message: { type: 'string' } }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  };
}

/**
 * Serves the document at /openapi.json and Swagger UI at /docs.
 * Call it in app.ts BEFORE the /api router; the document is built on the
 * first request (when every route is already registered) and cached.
 */
export function mountApiDocs(app: Application, options: OpenApiOptions): void {
  let cached: Record<string, unknown> | null = null;
  const getDocument = (): Record<string, unknown> => (cached ??= buildOpenApiDocument(app, options));

  app.get('/openapi.json', (_req: Request, res: Response) => {
    res.json(getDocument());
  });
  app.use(
    '/docs',
    swaggerUi.serve,
    swaggerUi.setup(undefined, {
      customSiteTitle: `${options.title} - API docs`,
      swaggerOptions: { url: '/openapi.json', persistAuthorization: true }
    })
  );
}
