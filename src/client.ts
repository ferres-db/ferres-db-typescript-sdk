import axios, {
  AxiosInstance,
  AxiosError,
  AxiosRequestConfig,
  InternalAxiosRequestConfig,
} from "axios";
import { z } from "zod";
import {
  ApiKeyInfo,
  Collection,
  CollectionConfig,
  CollectionDetail,
  CollectionListItem,
  CreateKeyResponse,
  CreateKeyResponseSchema,
  ApiKeyInfoSchema,
  CollectionDetailSchema,
  DeletePointsResult,
  DeletePointsResultSchema,
  EstimateSearchQuery,
  EstimateSearchResponse,
  EstimateSearchResponseSchema,
  ExplainSearchQuery,
  HybridSearchQuery,
  ListPointsResult,
  ListPointsResultSchema,
  ListReindexJobsResponse,
  ListReindexJobsResponseSchema,
  PatchCollectionRequest,
  Point,
  PointDetail,
  PointDetailSchema,
  ReindexJob,
  ReindexJobSchema,
  SearchExplanation,
  SearchExplanationSchema,
  SearchPointsResponse,
  SearchQuery,
  StartReindexResponse,
  StartReindexResponseSchema,
  SubgraphResponse,
  SubgraphResponseSchema,
  GetRestorePointsResponse,
  GetRestorePointsResponseSchema,
  RestoreResponse,
  RestoreResponseSchema,
  TierDistribution,
  TierDistributionSchema,
  UpsertResult,
  VectorDBClientOptions,
  VectorDBClientOptionsSchema,
  CollectionSchema,
  ListCollectionsResponseSchema,
  UpsertResultSchema,
  SearchPointsResponseSchema,
} from "./types";
import {
  VectorDBError,
  InvalidPayloadError,
  ConnectionError,
  createErrorFromResponse,
} from "./errors";

/**
 * Maximum batch size for upsert operations.
 */
const MAX_BATCH_SIZE = 1000;

/**
 * Client for interacting with FerresDB vector database.
 */
export class VectorDBClient {
  private readonly axiosInstance: AxiosInstance;
  private readonly apiKey: string | undefined;
  private readonly maxRetries: number;
  private readonly retryDelay: number;

  /**
   * Initialize the VectorDB client.
   *
   * @param options - Client configuration options (apiKey required for protected routes)
   */
  constructor(options: VectorDBClientOptions) {
    // Validate options
    const validatedOptions = VectorDBClientOptionsSchema.parse(options);

    this.apiKey = validatedOptions.apiKey;
    this.maxRetries = validatedOptions.maxRetries ?? 3;
    this.retryDelay = validatedOptions.retryDelay ?? 1000;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
    }

    // Create axios instance
    this.axiosInstance = axios.create({
      baseURL: validatedOptions.baseUrl.replace(/\/$/, ""),
      timeout: validatedOptions.timeout ?? 30000,
      headers,
    });

    // Setup request interceptor (e.g. for logging; Authorization already set above)
    this.axiosInstance.interceptors.request.use(
      (config: InternalAxiosRequestConfig) => {
        return config;
      },
      (error) => {
        return Promise.reject(error);
      },
    );

    // Setup response interceptor for error handling
    this.axiosInstance.interceptors.response.use(
      (response) => response,
      (error: AxiosError) => {
        if (error.response) {
          // API returned an error response
          const errorData = error.response.data as Record<string, unknown>;

          const errorType = (errorData.error as string) || "unknown";
          const message =
            (errorData.message as string) || error.message || "Unknown error";
          const code = (errorData.code as number) || error.response.status;

          // Pass the full error body as extra context (e.g. for budget_exceeded estimate)
          throw createErrorFromResponse(errorType, message, code, errorData);
        } else if (error.request) {
          // Request was made but no response received
          throw new ConnectionError(`No response received: ${error.message}`);
        } else {
          // Something else happened
          throw new VectorDBError(`Request setup error: ${error.message}`);
        }
      },
    );
  }

  /**
   * Make an HTTP request with automatic retry and exponential backoff.
   */
  private async request<T>(
    method: "GET" | "POST" | "DELETE" | "PATCH" | "PUT",
    path: string,
    data?: unknown,
    config?: AxiosRequestConfig,
  ): Promise<T> {
    const url = path.startsWith("/") ? path : `/${path}`;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const response = await this.axiosInstance.request<T>({
          method,
          url,
          data,
          ...config,
        });

        return response.data;
      } catch (error) {
        // Don't retry client errors (4xx) - these are thrown by the interceptor
        if (error instanceof VectorDBError) {
          if (
            error.code !== undefined &&
            error.code >= 400 &&
            error.code < 500
          ) {
            throw error;
          }
          // If it's a server error (5xx), continue to retry logic below
        }

        // Retry server errors (5xx) and connection errors
        if (attempt < this.maxRetries) {
          const waitTime = this.retryDelay * Math.pow(2, attempt); // Exponential backoff
          await this.sleep(waitTime);
          continue;
        }

        // Max retries reached
        if (error instanceof VectorDBError) {
          throw error;
        }

        // Handle axios errors that weren't caught by interceptor
        if (axios.isAxiosError(error)) {
          if (error.response) {
            const errorData = error.response.data as Record<string, unknown>;
            const errorType = (errorData.error as string) || "unknown";
            const message =
              (errorData.message as string) || error.message || "Unknown error";
            const code = (errorData.code as number) || error.response.status;
            throw createErrorFromResponse(errorType, message, code, errorData);
          } else if (error.request) {
            throw new ConnectionError(`No response received: ${error.message}`);
          }
        }

        throw new ConnectionError(
          `Request failed after ${this.maxRetries + 1} attempts: ${error}`,
        );
      }
    }

    throw new ConnectionError(
      `Request failed after ${this.maxRetries + 1} attempts`,
    );
  }

  /**
   * Sleep for a given number of milliseconds.
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Create a new collection.
   *
   * @param config - Collection configuration
   * @returns Created collection
   */
  async createCollection(config: CollectionConfig): Promise<Collection> {
    const body: Record<string, unknown> = {
      name: config.name,
      dimension: config.dimension,
      distance: config.distance,
    };
    if (config.enable_bm25 !== undefined) {
      body.enable_bm25 = config.enable_bm25;
    }
    if (config.bm25_text_field !== undefined) {
      body.bm25_text_field = config.bm25_text_field;
    }
    if (config.quantization !== undefined) {
      body.quantization = config.quantization;
    }
    if (config.tiered_storage !== undefined) {
      body.tiered_storage = config.tiered_storage;
    }
    if (config.retention_days !== undefined) {
      body.retention_days = config.retention_days;
    }
    const response = await this.request<Collection>(
      "POST",
      "/api/v1/collections",
      body,
    );

    return CollectionSchema.parse(response);
  }

  /**
   * Update mutable settings on an existing collection.
   *
   * Currently supports updating `retention_days`.
   * Pass `retention_days: null` to disable automatic data retention.
   *
   * @param name - Collection name
   * @param patch - Fields to update
   */
  async patchCollection(
    name: string,
    patch: PatchCollectionRequest,
  ): Promise<void> {
    await this.request("PATCH", `/api/v1/collections/${name}`, patch);
  }

  /**
   * List all collections.
   *
   * @returns List of collections
   */
  async listCollections(): Promise<CollectionListItem[]> {
    const response = await this.request<{ collections: CollectionListItem[] }>(
      "GET",
      "/api/v1/collections",
    );

    const validated = ListCollectionsResponseSchema.parse(response);
    return validated.collections;
  }

  /**
   * Get detailed information about a single collection.
   *
   * @param name - Collection name
   * @returns Collection details including num_points, distance, and stats
   */
  async getCollection(name: string): Promise<CollectionDetail> {
    const response = await this.request<CollectionDetail>(
      "GET",
      `/api/v1/collections/${name}`,
    );
    return CollectionDetailSchema.parse(response);
  }

  /**
   * Delete a collection.
   *
   * @param name - Collection name
   */
  async deleteCollection(name: string): Promise<void> {
    await this.request("DELETE", `/api/v1/collections/${name}`);
  }

  /**
   * Upsert points into a collection.
   *
   * Automatically batches points if the list exceeds MAX_BATCH_SIZE (1000).
   *
   * @param collection - Collection name
   * @param points - List of points to upsert
   * @returns Upsert result with upserted count and failed points
   */
  async upsertPoints(
    collection: string,
    points: Point[],
  ): Promise<UpsertResult> {
    if (points.length === 0) {
      return { upserted: 0, failed: [] };
    }

    // Batch points if necessary
    if (points.length <= MAX_BATCH_SIZE) {
      return this.upsertBatch(collection, points);
    }

    // Split into batches
    let totalUpserted = 0;
    const allFailed: Array<{ id: string; reason: string }> = [];

    for (let i = 0; i < points.length; i += MAX_BATCH_SIZE) {
      const batch = points.slice(i, i + MAX_BATCH_SIZE);
      const result = await this.upsertBatch(collection, batch);
      totalUpserted += result.upserted;
      allFailed.push(...result.failed);
    }

    return { upserted: totalUpserted, failed: allFailed };
  }

  /**
   * Upsert a single batch of points.
   */
  private async upsertBatch(
    collection: string,
    points: Point[],
  ): Promise<UpsertResult> {
    const response = await this.request<UpsertResult>(
      "POST",
      `/api/v1/collections/${collection}/points`,
      {
        points: points.map((p) => {
          const payload: Record<string, unknown> = {
            id: p.id,
            vector: p.vector,
            metadata: p.metadata,
          };
          if (p.namespace !== undefined) payload.namespace = p.namespace;
          if (p.ttl !== undefined) payload.ttl = p.ttl;
          if (p.vectors !== undefined) payload.vectors = p.vectors;
          return payload;
        }),
      },
    );

    return UpsertResultSchema.parse(response);
  }

  /**
   * Delete points from a collection by IDs.
   *
   * @param collection - Collection name
   * @param ids - List of point IDs to delete
   * @param namespace - When given, only points in this namespace are deleted for the provided ids
   * @returns The number of points actually deleted
   */
  async deletePoints(
    collection: string,
    ids: string[],
    namespace?: string,
  ): Promise<DeletePointsResult> {
    if (ids.length === 0) {
      throw new InvalidPayloadError("ids cannot be empty");
    }

    const body: Record<string, unknown> = { ids };
    if (namespace !== undefined) body.namespace = namespace;

    const response = await this.request<DeletePointsResult>(
      "DELETE",
      `/api/v1/collections/${collection}/points`,
      body,
    );

    return DeletePointsResultSchema.parse(response);
  }

  /**
   * Search for similar vectors in a collection.
   *
   * @param collection - Collection name
   * @param query - Search query with vector, limit, optional filter, and optional budget_ms
   * @returns Search response with results, took_ms, and optional query_id
   * @throws {BudgetExceededError} If budget_ms is set and estimated cost exceeds it (HTTP 422)
   */
  async search(
    collection: string,
    query: SearchQuery,
  ): Promise<SearchPointsResponse> {
    const body: Record<string, unknown> = {
      vector: query.vector,
      limit: query.limit,
      ...(query.filter && { filter: query.filter }),
      ...(query.budget_ms !== undefined && { budget_ms: query.budget_ms }),
      ...(query.namespace !== undefined && { namespace: query.namespace }),
      ...(query.vector_field !== undefined && {
        vector_field: query.vector_field,
      }),
      ...(query.rerank === true && { rerank: true }),
    };

    const response = await this.request<SearchPointsResponse>(
      "POST",
      `/api/v1/collections/${collection}/search`,
      body,
    );

    return SearchPointsResponseSchema.parse(response);
  }

  // ─── Tiered Storage ──────────────────────────────────────────────────

  /**
   * Get the distribution of points across storage tiers for a collection.
   *
   * Returns the count and estimated memory usage for each tier (Hot, Warm, Cold).
   * When tiered storage is not enabled, all points are reported as Hot.
   *
   * @param name - Collection name
   * @returns Tier distribution with point counts and memory estimates per tier
   * @throws {CollectionNotFoundError} If collection doesn't exist
   */
  async getTierDistribution(name: string): Promise<TierDistribution> {
    const response = await this.request<TierDistribution>(
      "GET",
      `/api/v1/collections/${name}/tiers`,
    );

    return TierDistributionSchema.parse(response);
  }

  /**
   * List API keys (requires valid API key with Editor/Admin role).
   *
   * @returns List of API key metadata (without raw key values)
   */
  async listKeys(): Promise<ApiKeyInfo[]> {
    const response = await this.request<ApiKeyInfo[]>("GET", "/api/v1/keys");
    return z.array(ApiKeyInfoSchema).parse(response);
  }

  /**
   * Create a new API key. The raw key is returned only once; store it securely.
   *
   * @param name - Display name for the key
   * @param allowedNamespaces - Optional namespaces this key is restricted to.
   *   When provided, the key can only access points in those namespaces.
   *   Omit or pass `undefined` for unrestricted access.
   * @returns Created key info including the raw `key` (only time it is returned)
   */
  async createKey(
    name: string,
    allowedNamespaces?: string[],
  ): Promise<CreateKeyResponse> {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new InvalidPayloadError("name is required");
    }
    const body: Record<string, unknown> = { name: trimmed };
    if (allowedNamespaces !== undefined) {
      body.allowed_namespaces = allowedNamespaces;
    }
    const response = await this.request<CreateKeyResponse>(
      "POST",
      "/api/v1/keys",
      body,
    );
    return CreateKeyResponseSchema.parse(response);
  }

  /**
   * Update the namespace restrictions on an existing API key.
   *
   * @param id - Numeric id of the key (from listKeys or createKey)
   * @param allowedNamespaces - New list of allowed namespaces, or `null` to
   *   remove all restrictions (grant unrestricted access).
   */
  async updateKey(id: number, allowedNamespaces: string[] | null): Promise<void> {
    await this.request("PUT", `/api/v1/keys/${id}`, {
      allowed_namespaces: allowedNamespaces,
    });
  }

  /**
   * Delete an API key by id.
   *
   * @param id - Numeric id of the key (from listKeys or createKey)
   */
  async deleteKey(id: number): Promise<void> {
    await this.request("DELETE", `/api/v1/keys/${id}`);
  }

  // ─── Query Cost Estimation ────────────────────────────────────────────

  /**
   * Estimate the cost of a search query **before** executing it.
   *
   * Returns estimated latency, memory consumption, HNSW nodes visited,
   * whether the query is "expensive", and optimisation recommendations.
   *
   * @param collection - Collection name
   * @param query - Estimate query with limit, optional filter, and optional include_history
   * @returns Detailed cost estimate (and optional historical percentiles)
   * @throws {CollectionNotFoundError} If collection doesn't exist
   */
  async estimateSearchCost(
    collection: string,
    query: EstimateSearchQuery,
  ): Promise<EstimateSearchResponse> {
    const body: Record<string, unknown> = {
      limit: query.limit,
      ...(query.filter && { filter: query.filter }),
      ...(query.include_history !== undefined && {
        include_history: query.include_history,
      }),
      ...(query.namespace !== undefined && { namespace: query.namespace }),
    };

    const response = await this.request<EstimateSearchResponse>(
      "POST",
      `/api/v1/collections/${collection}/search/estimate`,
      body,
    );

    return EstimateSearchResponseSchema.parse(response);
  }

  // ─── Explain Query ────────────────────────────────────────────────────

  /**
   * Search with a detailed explanation of each result.
   *
   * Returns **why** each result was returned (or filtered): score breakdown,
   * per-condition filter evaluation, ranking before/after filters, and HNSW
   * index statistics.
   *
   * @param collection - Collection name
   * @param query - Explain query with vector, limit, and optional filter
   * @returns Full explanation per result
   * @throws {CollectionNotFoundError} If collection doesn't exist
   * @throws {InvalidDimensionError} If vector dimension doesn't match collection
   */
  async searchExplain(
    collection: string,
    query: ExplainSearchQuery,
  ): Promise<SearchExplanation> {
    const body: Record<string, unknown> = {
      vector: query.vector,
      limit: query.limit,
      ...(query.filter && { filter: query.filter }),
    };

    const response = await this.request<SearchExplanation>(
      "POST",
      `/api/v1/collections/${collection}/search/explain`,
      body,
    );

    return SearchExplanationSchema.parse(response);
  }

  // ─── Hybrid Search ─────────────────────────────────────────────────────

  /**
   * Perform a hybrid search combining BM25 keyword matching and vector similarity.
   *
   * Requires the collection to have been created with `enable_bm25: true`.
   *
   * @param collection - Collection name (must have BM25 enabled)
   * @param query - Hybrid query with query_text, query_vector, limit, and optional alpha
   * @returns Search response with combined results
   */
  async hybridSearch(
    collection: string,
    query: HybridSearchQuery,
  ): Promise<SearchPointsResponse> {
    const body: Record<string, unknown> = {
      query_text: query.query_text,
      query_vector: query.query_vector,
      limit: query.limit,
      ...(query.alpha !== undefined && { alpha: query.alpha }),
      ...(query.fusion !== undefined && { fusion: query.fusion }),
      ...(query.rrf_k !== undefined && { rrf_k: query.rrf_k }),
      ...(query.namespace !== undefined && { namespace: query.namespace }),
    };

    const response = await this.request<SearchPointsResponse>(
      "POST",
      `/api/v1/collections/${collection}/search/hybrid`,
      body,
    );

    return SearchPointsResponseSchema.parse(response);
  }

  // ─── Point Operations ──────────────────────────────────────────────────

  /**
   * Get a single point by ID, including its vector and metadata.
   *
   * @param collection - Collection name
   * @param pointId - Unique point ID
   * @returns Point details with id, vector, metadata, and created_at
   */
  async getPoint(
    collection: string,
    pointId: string,
    namespace?: string,
  ): Promise<PointDetail> {
    let url = `/api/v1/collections/${collection}/points/${pointId}`;
    if (namespace !== undefined) {
      url += `?namespace=${encodeURIComponent(namespace)}`;
    }
    const response = await this.request<PointDetail>("GET", url);

    return PointDetailSchema.parse(response);
  }

  /**
   * List points in a collection with pagination.
   *
   * @param collection - Collection name
   * @param options - Pagination options (limit, offset, filter)
   * @returns Paginated list of points
   */
  async listPoints(
    collection: string,
    options?: {
      limit?: number;
      offset?: number;
      filter?: Record<string, unknown>;
    },
  ): Promise<ListPointsResult> {
    const params = new URLSearchParams();
    if (options?.limit !== undefined) {
      params.set("limit", String(options.limit));
    }
    if (options?.offset !== undefined) {
      params.set("offset", String(options.offset));
    }
    if (options?.filter !== undefined) {
      params.set("filter", JSON.stringify(options.filter));
    }

    const qs = params.toString();
    const path = `/api/v1/collections/${collection}/points${qs ? `?${qs}` : ""}`;

    const response = await this.request<ListPointsResult>("GET", path);
    return ListPointsResultSchema.parse(response);
  }

  // ─── Reindex ──────────────────────────────────────────────────────────

  /**
   * Start a background reindex job for a collection.
   *
   * Rebuilds the ANN index from scratch without blocking searches.
   * At most one reindex job can run per collection at a time.
   *
   * @param collection - Collection name
   * @returns Response with the job ID and initial status
   * @throws {CollectionNotFoundError} If collection doesn't exist
   * @throws {CollectionAlreadyExistsError} If a reindex is already running
   */
  async startReindex(collection: string): Promise<StartReindexResponse> {
    const response = await this.request<StartReindexResponse>(
      "POST",
      `/api/v1/collections/${collection}/reindex`,
    );
    return StartReindexResponseSchema.parse(response);
  }

  /**
   * Get the status of a specific reindex job.
   *
   * @param collection - Collection name
   * @param jobId - Reindex job ID
   * @returns Current job status, progress, and statistics
   * @throws {CollectionNotFoundError} If collection or job doesn't exist
   */
  async getReindexJob(collection: string, jobId: string): Promise<ReindexJob> {
    const response = await this.request<ReindexJob>(
      "GET",
      `/api/v1/collections/${collection}/reindex/${jobId}`,
    );
    return ReindexJobSchema.parse(response);
  }

  /**
   * List all reindex jobs for a collection (newest first).
   *
   * @param collection - Collection name
   * @returns List of reindex jobs
   * @throws {CollectionNotFoundError} If collection doesn't exist
   */
  async listReindexJobs(collection: string): Promise<ReindexJob[]> {
    const response = await this.request<ListReindexJobsResponse>(
      "GET",
      `/api/v1/collections/${collection}/reindex`,
    );
    const validated = ListReindexJobsResponseSchema.parse(response);
    return validated.jobs;
  }

  // ─── Graph ──────────────────────────────────────────────────────────────

  /**
   * Create a non-directed relation (graph edge) between two points.
   *
   * Both points must exist in the collection. The edge is persisted in the WAL
   * and reflected in the `relations` field of each point.
   *
   * @param collection - Collection name
   * @param fromId - ID of the source point
   * @param toId - ID of the target point
   * @throws {CollectionNotFoundError} If collection doesn't exist
   */
  async linkPoints(
    collection: string,
    fromId: string,
    toId: string,
  ): Promise<void> {
    await this.request(
      "POST",
      `/api/v1/collections/${collection}/points/link`,
      { from: fromId, to: toId },
    );
  }

  /**
   * Retrieve a BFS subgraph rooted at a given point.
   *
   * @param collection - Collection name
   * @param centerId - ID of the center (root) point for BFS traversal
   * @param options - Optional traversal options (depth, seed, limit)
   * @returns Subgraph with `nodes` and `edges` arrays
   * @throws {CollectionNotFoundError} If collection doesn't exist
   */
  async getSubgraph(
    collection: string,
    centerId: string,
    options?: { depth?: number; seed?: number; limit?: number },
  ): Promise<SubgraphResponse> {
    const params = new URLSearchParams({ center_id: centerId });
    if (options?.depth !== undefined) params.set("depth", String(options.depth));
    if (options?.seed !== undefined) params.set("seed", String(options.seed));
    if (options?.limit !== undefined) params.set("limit", String(options.limit));

    const response = await this.request<SubgraphResponse>(
      "GET",
      `/api/v1/collections/${collection}/graph/subgraph?${params.toString()}`,
    );
    return SubgraphResponseSchema.parse(response);
  }

  // ─── Point-in-Time Recovery (PITR) ──────────────────────────────────────

  /**
   * List available restore points (snapshot + WAL timestamps) per collection.
   *
   * @returns Object with a `collections` array of restore points
   */
  async getRestorePoints(): Promise<GetRestorePointsResponse> {
    const response = await this.request<GetRestorePointsResponse>(
      "GET",
      "/api/v1/admin/restore/points",
    );
    return GetRestorePointsResponseSchema.parse(response);
  }

  /**
   * Restore one or all collections to their state at a given Unix timestamp.
   *
   * The server loads the latest snapshot before `timestamp` and replays the
   * WAL up to that point. **This restarts the in-memory state of the affected
   * collection(s).**
   *
   * @param timestamp - Target Unix timestamp in seconds
   * @param collection - Collection name to restore. When omitted, all collections are restored.
   * @returns Response with a message and list of restored collection names
   */
  async restoreToTimestamp(
    timestamp: number,
    collection?: string,
  ): Promise<RestoreResponse> {
    const body: Record<string, unknown> = { timestamp };
    if (collection !== undefined) body.collection = collection;
    const response = await this.request<RestoreResponse>(
      "POST",
      "/api/v1/admin/restore",
      body,
    );
    return RestoreResponseSchema.parse(response);
  }
}

/**
 * Interface for VectorDBClient (for type checking).
 */
export interface IVectorDBClient {
  createCollection(config: CollectionConfig): Promise<Collection>;
  patchCollection(name: string, patch: PatchCollectionRequest): Promise<void>;
  listCollections(): Promise<CollectionListItem[]>;
  getCollection(name: string): Promise<CollectionDetail>;
  deleteCollection(name: string): Promise<void>;
  upsertPoints(collection: string, points: Point[]): Promise<UpsertResult>;
  deletePoints(
    collection: string,
    ids: string[],
    namespace?: string,
  ): Promise<DeletePointsResult>;
  search(collection: string, query: SearchQuery): Promise<SearchPointsResponse>;
  hybridSearch(
    collection: string,
    query: HybridSearchQuery,
  ): Promise<SearchPointsResponse>;
  estimateSearchCost(
    collection: string,
    query: EstimateSearchQuery,
  ): Promise<EstimateSearchResponse>;
  searchExplain(
    collection: string,
    query: ExplainSearchQuery,
  ): Promise<SearchExplanation>;
  getTierDistribution(name: string): Promise<TierDistribution>;
  getPoint(
    collection: string,
    pointId: string,
    namespace?: string,
  ): Promise<PointDetail>;
  listPoints(
    collection: string,
    options?: {
      limit?: number;
      offset?: number;
      filter?: Record<string, unknown>;
    },
  ): Promise<ListPointsResult>;
  listKeys(): Promise<ApiKeyInfo[]>;
  createKey(name: string, allowedNamespaces?: string[]): Promise<CreateKeyResponse>;
  updateKey(id: number, allowedNamespaces: string[] | null): Promise<void>;
  deleteKey(id: number): Promise<void>;
  startReindex(collection: string): Promise<StartReindexResponse>;
  getReindexJob(collection: string, jobId: string): Promise<ReindexJob>;
  listReindexJobs(collection: string): Promise<ReindexJob[]>;
  linkPoints(collection: string, fromId: string, toId: string): Promise<void>;
  getSubgraph(
    collection: string,
    centerId: string,
    options?: { depth?: number; seed?: number; limit?: number },
  ): Promise<SubgraphResponse>;
  getRestorePoints(): Promise<GetRestorePointsResponse>;
  restoreToTimestamp(timestamp: number, collection?: string): Promise<RestoreResponse>;
}
