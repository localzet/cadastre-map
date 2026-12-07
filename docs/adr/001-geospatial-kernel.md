# ADR-001: portable geospatial matching kernel

Status: proposed (existing JS implementation remains reference).
Decision: Rust core, PHP application/backend, TypeScript UI/SDK, Python only existing ETL until migration is justified.

## Scope and boundaries
Do not rebuild GEOS, PROJ or a database. The proprietary project logic is candidate generation, scoring, reciprocal deduplication, conflict resolution, provenance, source identity and versioned policies. Reuse tested geometry primitives and validate against GEOS/PostGIS. The matcher is pure and deterministic: no database, network, HTTP or operator decisions inside it.

## Target
- Rust workspace: geo-core (geo/geo-types, rstar, serde), geo-cli (GeoJSON/NDJSON), geo-wasm (wasm-bindgen), geo-service (optional native batch API).
- PHP backend owns authorization, canonical building UUID, revision history, transactional decisions, API and orchestration. PostgreSQL/PostGIS for persisted geometry, GiST and relational constraints. Start with HTTP/CLI boundary; PHP FFI optional only after measurement.
- TypeScript UI, typed SDK, Web Worker with WASM for local previews. No second independent algorithm.
- GeoParquet/Arrow adapters via geoarrow-rs or DuckDB; GAR XML streaming importer can later move to Rust quick-xml. Python remains useful for ETL but is not required in the target core.
- WGS84 GeoJSON boundary; explicit projected CRS/local metric operations; never silently compute metric areas in degrees. Handle holes, MultiPolygon, invalid topology, antimeridian and limits. Production may use GEOS native for repair/validation, with cross-engine parity tests.
- Input source reference: source, external_id, release/version, geometry, provenance. Output immutable match evidence, algorithm version, policy/thresholds, IoU, coverage on each side, ambiguity and limits. Canonical IDs and human decisions are outside the kernel.

## Migration
1. Freeze versioned cross-language fixtures from JS, including adversarial cases and expected tolerances.
2. Port scoring and bounded indexing to Rust; compare identical datasets and measure latency/RSS. No speed claims before benchmarks.
3. Expose CLI and WASM using the same Rust implementation; shadow-compare against JS.
4. Integrate with PHP via local service; persist reviewed associations in PostGIS. Introduce explicit merge/split events; never auto-assign cadastral numbers.
5. Replace JS reference only after parity and performance acceptance.

References: https://docs.rs/geo/ ; https://docs.rs/rstar/ ; https://geoarrow.org/geoarrow-rs/ ; https://libgeos.org/ ; https://postgis.net/ ; https://rustwasm.github.io/wasm-bindgen/ .
